# Toolshed

[![Release](https://img.shields.io/github/v/release/CaillouMalade/Toolshed)](https://github.com/CaillouMalade/Toolshed/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Toolshed is a desktop app for musicians on Windows and Apple Silicon Macs. Give it a song, and it splits the recording into six parts: vocals, drums, bass, guitar, piano, and other. It saves every finished track in a local library. You can build backing tracks, slow passages down without changing pitch, and play along with chords, synced lyrics, draft guitar and bass tabs, and a Beta drum sheet. Once the selected model is cached, local files separate offline. The screenshots below show earlier builds.

![Toolshed main workspace showing About this track and Practice on the left, the six-part mixer with presets, chips, waveforms, and scribbled-out missing Piano on the right, and the docked player bar at the bottom](docs/images/mixer.png)
*The main workspace shows About this track, Practice, the six-part mixer, and the docked player bar on a synthetic demo track.*

## What you can do with Toolshed

### Learn a song

Start from the search and link field or drop a local file into the window. When you search by artist or song title, Toolshed queries Deezer's public catalog and matches the track to YouTube. It shows the best upload and up to four alternatives so you can check the match before downloading. You can also paste a link from YouTube, YouTube Music, SoundCloud, Bandcamp, or Deezer, press `Ctrl+V` (`Cmd+V` on Mac) anywhere in the window, or drop a browser `.url` or `.webloc` shortcut. For local files, Toolshed accepts any audio or video format that FFmpeg can decode, including MP3, WAV, FLAC, M4A, AAC, OGG, Opus, AIFF, MP4, MOV, MKV, and WEBM.

Before separation starts, Toolshed estimates how long the run will take. Once your computer has past runs in the library, Toolshed bases that estimate on your own timings. When separation finishes, the About this track card lists the key, tempo, time signature, length, and model as pills, followed by Instruments detected ordered loudest first. A part the engine did not find has no row and no chip in the mixer; the Fix menu's "A part is missing" item helps bring it back. Every separated track stays in Your library with its separation date and model. You can search saved tracks from the start screen or the Library dialog, where the loaded track has the label "In the mixer". Reopening a saved track takes a few seconds instead of another separation run.

![Toolshed start screen showing the file chooser, search and link field, ready engine line, and Your library listing separated tracks with dates and models](docs/images/start-library.png)
*The start screen holds the file chooser, the song search and link field, and Your library with separation dates and models for synthetic demo tracks.*

![Your library dialog open over the mixer, showing Find in your library, the loaded track marked In the mixer, and Open and delete controls for saved tracks](docs/images/library-dialog.png)
*The Library dialog opens over the mixer so you can search, reopen, or delete saved synthetic demo tracks.*

### Make a backing track

Once a track is open, the mixer builds a backing track in one click. Pick a preset when the track has those parts: Everything, No vocals, No guitar, No drums, No bass, or Drums and bass. You can also click any chip in Parts heard to mute that part or bring it back. Double-click a chip to solo that part, and double-click again to hear the whole band.

Each active part has a volume slider and a waveform. Double-click a slider to reset it to 0 dB, and click anywhere on a waveform to jump to that spot. Your volume balance stays unchanged when you mute or solo parts. Open Export to save the full-length parts mix (even while comparing the original or looping a passage) as a 16-bit or 32-bit float WAV file, including your part balance, playback speed, pitch setting, and transposition. You can also copy chosen parts into a folder as separate 32-bit float WAV files.

![The mixer configured as a backing track with the No guitar preset active, Guitar struck out and dimmed, and Other adjusted to -3.0 dB](docs/images/backing-track.png)
*The mixer builds a backing track with presets, part chips, and per-part volume sliders on a synthetic demo track.*

![The Export dialog showing the backing mix summary with Guitar left out and Other at -3.0 dB at 0.85x speed with pitch kept, WAV format selector, and checkboxes to export individual parts](docs/images/export.png)
*The Export dialog saves the current mix or copies separate part WAV files from a synthetic demo track.*

### Practise a hard passage

The player bar stays docked at the bottom of the window while you scroll, so playback, skipping, speed, and looping remain visible. You can slow a track down to 0.5x or speed it up to 1.5x. Keep pitch holds the original key with a custom phase-vocoder pitch shifter, or you can uncheck Keep pitch so pitch follows speed like tape. Transpose shifts the whole track up or down by up to 12 semitones to match another tuning or vocal range, and exported mixes keep that transposition.

To repeat hard bars, set an A-B loop with Set A, Set B, and Loop. Toolshed applies a 20-millisecond equal-power crossfade at the loop seam to prevent clicks. Turn on the Beta metronome to hear a tick aligned to the track's detected beats across speed changes and loops. A slider under it sets the click's volume from -30 dB, which is off, to +12 dB. When the song has named sections, the Play a part on repeat card under Utilities lists them. Click one to play from there, or press its loop button to repeat that whole part with the A-B loop. Keyboard shortcuts work across the page and ignore key presses while a text field has focus:

| Key | Action |
|---|---|
| `Space` | Play or pause |
| Left and right arrow keys | Skip back or forward 10 seconds |
| `-` and `+` | Slow down or speed up playback |
| Up and down arrow keys | Pick a mixer row when focus is inside the mixer |
| `M` and `S` | Mute or solo the highlighted part |
| `[`, `]`, and `L` | Set loop start, set loop end, and toggle the loop |
| `O` | Switch between the separated parts and the original mix |
| `Ctrl` with `-`, `+`, or `0` (`Cmd` on a Mac) | Make the interface smaller or larger, or reset it to 100% |

Click the `?` button in the top-right corner of the header to view the full shortcut list. If you use voice dictation, you can turn letter shortcuts off in Settings.

To tune your guitar or bass, tick Tuner in the Utilities card (called Practice in earlier versions). Toolshed pauses the track, listens through your microphone, and shows the nearest note, a needle from flat to sharp, and the cents, and marks the note in tune within 5 cents. It is chromatic, uses A = 440 Hz, and reaches down to a bass's low E. Pick a tuning (standard, drop D, half-step down, DADGAD, open D, E, G or C, or bass) to tune string by string, and click a string's note to hear it; in chromatic mode the twelve notes of the octave you choose are there to play. The sound stays on your computer, and unticking the box or pressing play releases the microphone. The Utilities panel docks on the right and the rest of the app narrows beside it; drag its edge to make it wider or narrower.

![Practice card with Keep pitch enabled, Transpose set to -2 semitones, and Metronome Beta enabled, alongside the docked player bar at 0.75x speed and an active A-B loop from 0:20.0 to 0:40.0](docs/images/practice.png)
*The Practice card and player bar slow playback, transpose the track, turn on the Beta metronome, and loop a passage on a synthetic demo track.*

### Play along

Below the mixer, the Chords card comes first, with the Beta Tab card under it. Both start folded: click a card's title to open or close it. Toolshed estimates chords including major, minor and seventh chords. Paste a chord sheet or correct an individual chord to change the line above the lyrics too. Diagrams use standard tuning. A slash chord without a suitable fingering stays on the chord line. It also highlights the current and next chord and draws a keyboard-navigable chord strip. When you transpose the track, every chord name and guitar shape updates to match. Set a capo with the - and + buttons, up to the 9th fret, and the chord names and shapes show what to play with that capo. The sound does not change.

Lyrics appear below the chords with chord names placed over the matching words. Choose Get lyrics to send the artist, title and duration to lrclib.net for a lookup. Links and local file tags can fill in the fields. Automatic lookup is opt-in under Settings. Toolshed uses the vocal part locally to estimate word timing. If the match is wrong, click "Wrong lyrics?" to edit the artist and title. You can also transcribe the vocals offline on your computer with Whisper. Toolshed asks before downloading the 486 MB speech model on first use. When timed lyrics contain a repeating chorus, Toolshed names the song's sections: Intro, Verse, Chorus, Bridge, Instrumental, and Outro. They appear in the Play a part on repeat card under Utilities.

The Beta Tab card switches between Guitar, Bass, and Beta Drums. Guitar and Bass generate draft tablature in standard tuning and keep hand movement compact. Guitar starts on Auto. If notes are missing, try Guitar, Other or All parts and choose Rebuild tab. Auto can miss sustained notes or mistake keyboards for guitar. The arrow keys step through notes and drum hits. Buttons let you view or copy the tab as plain text. Beta Drums extracts kick, snare, and hi-hat hits from the separated drum part through signal processing, with no neural model or extra download. It plots hit velocity and ghost notes onto sixteenth-note bars in the track's time signature, lets you click anywhere on the sheet to play from that beat, and includes a copyable text drum tab with `BD`, `SD`, and `HH` labels. It leaves out toms and other cymbals. Every Play along view stays in sync with playback across speed changes, seeks, and A-B loops. While the song plays, each chord, note and lyric lights up 60 milliseconds before you hear it, so you have a moment to get ready.

![Play along on Chords showing song sections to jump to or loop, guitar chord diagrams, Now and Next, the chord strip, and synced lyrics with chords above words](docs/images/play-along.png)
*Play along on Chords shows song sections, guitar chord shapes, the chord strip, and synced placeholder lyrics on a synthetic demo track.*

![Play along on Tab Beta with Guitar selected, showing the draft six-string tablature grid, playhead cursor, note count, and copy button](docs/images/play-along-tab.png)
*Play along on the Beta Tab view shows draft guitar tablature on a synthetic demo track.*

![Play along on Tab Beta with Drums Beta selected, showing kick, snare, and hi-hat hits on sixteenth-note bars in 4/4 time with copyable text view](docs/images/play-along-drums.png)
*Play along on the Beta Drums view plots kick, snare, and hi-hat hits on 4/4 bars for a synthetic demo track.*

### Fix a rough split

When a separation has bleed or missing detail, the Fix menu in the top bar gives you three options:

- "Try the bigger model" or "Try the smaller model" separates the whole track again with the next model by size that gives the same parts, named in brackets: from HT Demucs 6 it offers BS-RoFormer SW, and from BS-RoFormer SW it offers HT Demucs 6. Toolshed sizes the models by their weights, so a new model takes its place without a change to the app. It works from the decoded original mix saved in the run folder, so Toolshed never fetches a link twice, and opens the new version when it is done. The first version stays in your library.
- "One part isn't separated well..." opens one repair dialog where you pick the part and answer at most one question about what sounds wrong. You can report other instruments inside the part, a thin or watery sound with gaps, or a guitar or piano still mixed into Other. Toolshed runs the matching repair while playback continues: reducing bleed, redoing that part with the other six-part model, or splitting an instrument out of Other. The mix is preserved within storage precision. New tracks support one undo and a reset to the first separation. Older WAV runs retain their undo history. After a repair or undo, rebuild notation against the changed parts. Manual edits and pasted sheet text stay in the track folder.
- "A part is missing..." helps when the engine found no guitar, piano or other part you can hear. It offers the same "Try the bigger model" or "Try the smaller model", a look for a guitar or piano in Other with that instrument's own model, or to show what the engine found anyway. Each choice has a small (i) note that says why it may help.

Press `O` while listening to switch between the separated parts and the original mix.

![The two-item Fix menu open in the top bar over an HT Demucs 6 run, offering to separate again with the heavier model or fix one part](docs/images/fix-menu.png)
*The Fix menu in the top bar offers the heavier model or single-part repair on a synthetic demo track separated with HT Demucs 6.*

![The One part isn't separated well dialog with Drums selected, showing the single diagnostic question and the As separated to Less bleed slider](docs/images/fix-part.png)
*The part repair dialog reduces bleed, redoes one part, or extracts an instrument while playback continues on a synthetic demo track.*

### Settings and dark mode

In Settings, you can choose between the two six-part separation models, BS-RoFormer SW and HT Demucs 6, with their Speed and Quality gauges and time estimates. You can switch Appearance between Light, Dark, and System, which updates both the window and the title bar and saves your choice for the next launch. Interface size makes everything smaller or larger, from 75% to 175%. You can also turn letter mixer shortcuts on or off. Under Advanced engine settings, "What do these do?" explains each engine command and option in one line. Click "Save the activity log..." to export a plain-text summary of recent app and engine events for troubleshooting. The export omits your home folder and username and sends nothing over the network.

![Toolshed Settings dialog showing Separation model choices with Speed and Quality gauges, Appearance selector for Light, Dark, and System, Letter keys toggle, and Save the activity log button](docs/images/settings.png)
*Settings lets you choose a separation model, switch Appearance modes, toggle letter shortcuts, and save a redacted activity log.*

## Download and first launch

Download the latest installer from the [Releases page](https://github.com/CaillouMalade/Toolshed/releases). The 64-bit Windows `.exe` installer is 2.5 MB for v0.3.1, 2.46 MiB when built locally for v0.4.0, and 2.47 MiB for v0.4.1. The Apple Silicon macOS `.dmg` installer is 22.1 MB for v0.3.1 because it bundles a self-contained LGPL FFmpeg build. Before v0.2, Toolshed used the name Music Encoder. Your separated tracks and settings carry over because the data folder identifier `dev.musicencoder.app` stayed the same.

Both installers are unsigned, so your operating system asks you to confirm once:

- On Windows, run the `.exe` installer. It installs for your user account only without administrator rights, replaces an older Music Encoder install, and keeps your library. If Windows SmartScreen displays "Windows protected your PC", choose "More info", then "Run anyway".
- On Apple Silicon Macs, open the `.dmg` and drag `Toolshed.app` into Applications. If an older `Music Encoder.app` is still in Applications, move it to the Bin; your tracks stay untouched. On first launch, macOS blocks unsigned apps. Open System Settings, then Privacy & Security, and choose "Open Anyway", or run `xattr -dr com.apple.quarantine "/Applications/Toolshed.app"` in Terminal.

The installer stays small because it omits Python, PyTorch, and model weights. It bundles the desktop app, the Shantell Sans font, third-party licence texts, and an engine bundle of about 95 kB with `pyproject.toml`, `uv.lock`, and the engine wheel. On first launch, Toolshed runs a one-time engine setup that downloads `uv`, Python 3.12, the locked Python libraries, and on Windows an LGPL FFmpeg build. Setup checks pinned downloads against fixed SHA-256 checksums and lock-file hashes. It downloads about 460 MB for the processor build on Windows, 2.9 GB for the NVIDIA build on Windows, or about 350 MB on an Apple Silicon Mac. The Mac figure is 353 MB calculated from the v0.3.2 lock file plus `uv` and Python. Separation models download from their publishers the first time you use each one: 55 MB for HT Demucs 6 and 699 MB for BS-RoFormer SW. After setup and models are on disk, local files separate offline.

## Requirements

- Toolshed runs on 64-bit Windows 10 or 11 on Intel or AMD processors, or macOS 14 or later on Apple Silicon Macs with M1 or newer chips. PyTorch no longer supports Intel Macs.
- You do not need a dedicated GPU. On Windows without an NVIDIA card, Toolshed defaults to HT Demucs 6. On a Ryzen 9 8945HS CPU, HT Demucs 6 separated a 2:57 track in 50 seconds and completed a full engine run on a 3:00 synthetic track in 58.4 seconds.
- On Windows with an NVIDIA card and driver 528.33 or newer, Toolshed defaults to BS-RoFormer SW for higher separation quality. On an RTX 4050 Laptop GPU, BS-RoFormer SW separated a 2:57 track in 42.4 seconds. On a 3:00 synthetic track, the full CUDA run took 47.9 seconds in engine 0.1.0. In engine 0.3.2, with time signature detection added, the full CUDA run took 54.4 seconds total, with 41.7 seconds spent in separation. Engine 0.4.0 runs the model in half precision on NVIDIA cards, about twice as fast with the same separation quality: 21.8 seconds of separation and 36.6 seconds for the full run, chords included. On CPU, BS-RoFormer SW took 777 seconds for the 2:57 track, about 13 minutes or 4.4x slower than real time.
- On Apple Silicon Macs, Toolshed uses PyTorch's `mps` backend with CPU fallback and defaults to HT Demucs 6. BS-RoFormer SW is available in Settings. In one test on an Apple Silicon Mac, BS-RoFormer SW on the Apple GPU took 119.6 seconds for one song, from start to finish. That is a single measurement, not a benchmark.
- On Windows, the installed engine takes 1.43 GB measured for the processor build, shown as about 1.4 GB in setup, or 5.15 GB measured for the NVIDIA build, shown as about 5.1 GB. Plan extra disk space for downloaded models: 55 MB for HT Demucs 6, 699 MB for BS-RoFormer SW, 0.2 MB for Basic Pitch tabs, and 486 MB if you use local Whisper lyric transcription. New tracks use 16-bit FLAC for the parts and the original. Storage varies with the recording. Older float WAV tracks still play. Version 0.4.1 cannot play new FLAC runs.

## Good to know

- **Audio links use yt-dlp and never bypass copy protection.** Toolshed fetches audio from YouTube, SoundCloud, Bandcamp, and other supported sites with [yt-dlp](https://github.com/yt-dlp/yt-dlp), which may go against those sites' terms of use. Use Toolshed for personal practice with music you have the right to use. It queries Deezer's public API for metadata only, matches the track to YouTube, and refuses links from Spotify, Apple Music, TIDAL, and Amazon Music.
- **Separation models are for personal, non-commercial use.** BS-RoFormer SW declares no licence and undisclosed training data, and the author of HT Demucs 6 describes its weights as likely CC BY-NC. This repository commits no model weights, and the installers bundle none. Toolshed downloads weights from their publishers on first use and checks them by SHA-256 or pinned commit. Read [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for every model, library, font, and generated third-party notice.
- **Local audio files never leave your computer.** When a link or file tags supply an artist and title, Toolshed queries lrclib.net and sends only the artist, title, and track length. Local vocal transcription runs offline once the Whisper model is on disk. The desktop app loads no external fonts or images from the network. It bundles Shantell Sans, receives thumbnails from the engine as `data:` URIs, and enforces a Content Security Policy that blocks external loads.
- **Uninstalling leaves your track library safe by default.** On Windows, remove Toolshed from Settings, then Apps, and tick "Also delete the engine and downloaded models" to free that disk space. If your library holds tracks, the uninstaller asks before deleting them and selects No by default. On macOS, drag `Toolshed.app` to the Bin; your engine and separated library stay in `~/Library/Application Support/dev.musicencoder.app/` until you remove them.

## Under the hood

### How Toolshed works end to end

Toolshed splits into two independent programs that communicate through a command-line contract. The desktop app in `app/` combines a Tauri 2 Rust shell, a React and TypeScript interface, and a Web Audio mixer. The command-line engine in `engine/` runs Python and PyTorch. The Python engine handles separation and audio analysis, while the Rust shell and browser engine handle resampling, low-latency playback, and rendering. Neither side imports the other, so you can test and upgrade each side on its own.

```mermaid
flowchart LR
    I["Input: file, link, or song search"] --> F["Engine fetch and decode: yt-dlp and FFmpeg to 44.1 kHz float32 WAV"]
    F --> S["Separation model: BS-RoFormer SW or HT Demucs 6, overlap-add"]
    S --> A["Analysis: key, tempo, beats, time signature, loudness, part activity, and on-demand chords, sections, lyrics, tab, drums"]
    A --> L[("Local app library: stems/*.flac, mix.flac, result.json, playalong/*.json")]
    L --> P["Rust toolshed-pcm resampler: 64-tap Kaiser sinc to device rate"]
    P --> M["Web Audio mixer and play-along: phase-vocoder speed and pitch, canvas waveforms, tabs, and drum sheet"]
```

### The engine and app JSON contract

Every call between the desktop shell and the Python engine follows schema version 1 in [engine/CONTRACT.md](engine/CONTRACT.md). The app runs subcommands with `--json`: `process`, `models`, `resolve`, `search`, `rework`, `chords`, `tab`, `drums`, `lyrics`, and `version`. On stdout, the engine writes newline-delimited UTF-8 JSON events. Progress events report a monotonically increasing overall `percent`, and each command ends with one `done` event with `result_path` or one `error` event with a machine-readable `error_type` and an optional `reason`. Diagnostics go to stderr.

A new track keeps a 44.1 kHz stereo FLAC per part under `stems/`, the original `mix.flac` and an atomic `result.json` with the gain needed to restore levels. Generated notation lives under `playalong/` and carries the stem revision after changes. The beta saves practice settings, position and kept loops in `practice.json`, and the "Build up speed" progress of each loop in `drills.json`. An unreadable file is left alone. The capo is kept separately in webview storage. Review saved activity reports before sharing them, as track names may remain.

### The two separation models and why

The engine supports seven pretrained separators behind a model-agnostic `Separator` interface: `bs_roformer_sw`, `htdemucs_6s`, `htdemucs_ft`, `scnet_xl_ihf`, `bs_roformer_4stems_ft`, `melband_guitar`, and `melband_vocals_kj`, plus a weightless `hpss-baseline` for development. Settings narrows the picker to the two six-part models that keep guitar and piano on separate channels, BS-RoFormer SW and HT Demucs 6.

We measured the numbers below on the development laptop: Windows 11, an RTX 4050 Laptop 6 GB GPU, and a Ryzen 9 8945HS CPU. Full tables and methods are in [docs/justification/engine.md](docs/justification/engine.md), sections 11.4, 11.5, and 11.7. Four-stem quality is median SDR in dB across 50 MUSDB18 test clips, each 6.8 seconds long, encoded as AAC MP4 and run through the command line. Because MUSDB18 has no guitar stem, we measured guitar quality on a remix test of 50 GuitarSet acoustic guitar recordings mixed over MUSDB backing. We also scored a harder 11-clip subset that keeps each non-guitar song's own `other` stem. We measured timing and peak GPU memory on a 2:57 track with the GPU starting at 55 C or cooler.

| Model | Default on | Vocals, dB | Drums, dB | Bass, dB | Other, dB | Guitar remix, dB | Guitar hard, dB | 2:57 on GPU | 2:57 on CPU | Peak GPU memory | Download |
|---|---|---|---|---|---|---|---|---|---|---|---|
| BS-RoFormer SW | CUDA | 12.13 | 11.28 | 10.17 | 8.00 | 14.83 | 11.15 | 42.4 seconds, 4.2x real time; 20.6 seconds on a 3:00 mix in v0.4 | 777 seconds, 4.4x slower | 1,656 MB, 1,446 MB in v0.4 | 699 MB |
| HT Demucs 6 | CPU and Mac | 8.78 | 9.07 | 8.37 | 5.01 | 9.90 | 5.14 | 6.5 seconds, 27x real time | 50 seconds | 848 MB | 55 MB |

Since v0.4, BS-RoFormer SW runs in half precision on NVIDIA cards. On the same 50 MUSDB18 clips, its medians are unchanged to the hundredth of a dB, and no clip moved by more than 0.062 dB on any part. We did not rerun the guitar remix test.

BS-RoFormer SW beats HT Demucs 6 by 1.8 to 3.4 dB on MUSDB18 stems, by 4.9 dB on the guitar remix test, and by 6.0 dB on the harder subset. It uses 1,656 MB of GPU memory on a 6 GB card, or 1,446 MB since v0.4. It also beats every tested ensemble and cascade on quality per minute. A vocal-specialist cascade gained 0.26 dB on drums, ran 2.1x slower, and required an extra 913 MB download, so we left it out. On CPU, BS-RoFormer SW takes 777 seconds for a 2:57 song, about 13 minutes, while HT Demucs 6 finishes in 50 seconds. Because of that gap, the engine picks the default model for your hardware and falls back to HT Demucs 6 on CPU if CUDA runs out of memory in `auto` mode.

Two caveats apply to these numbers. First, the tests score 6.8-second clips rather than full songs, with no blind listening test. Second, BS-RoFormer SW does not disclose its training data, so its MUSDB18 scores may be inflated. The harder remix subset was selected using the predictions of both models being compared. Treat its margin as exploratory. GuitarSet transcription on isolated guitar measures a different task from getting a playable tab out of a full mix. See [the project log](PROJECT_LOG.md) for paired whole-pipeline results and failures.

### Performance and audio quality

We measured every optimization before and after on the same Windows 11 laptop with an RTX 4050 Laptop GPU and a Ryzen 9 8945HS CPU. Full logs are in [PROJECT_LOG.md](PROJECT_LOG.md) and [docs/justification/README.md](docs/justification/README.md).

- **Engine track analysis sped up by about 4.5x with identical output.** In V1, the `describe` stage took 6.95 to 7.02 seconds on a 3:00 synthetic track, longer than `htdemucs_6s` separation on GPU. We moved SciPy's harmonic median filter onto 8 threads and cut key analysis from 1.86 seconds to 0.83 seconds. We computed part activity in one cache-sized pass per part in parallel and cut that step from 1.11 seconds to 0.09 seconds. Running tempo, key, loudness, and activity concurrently while warming up librosa on a background thread during separation brought `describe` down to 1.42 to 1.56 seconds. That cut the total `htdemucs_6s` engine run from 17.8 seconds to between 12.5 and 13.7 seconds.
- **Native-rate playback and Rust resampling raised offline mixer SNR from 18 dB to 121.0 dB at 44.1 kHz.** Early testing on macOS produced grainy, slow audio because v0.1 forced a 44.1 kHz `AudioContext` on 48 kHz hardware and kept the pitch shifter wired in at 1.00x. In v0.2, `AudioContext` runs at the device's native sample rate, and only gain nodes run in the path at 1.00x with no transpose. A zero-dependency Rust crate, `toolshed-pcm`, compiled at `opt-level = 3`, decodes parts and resamples them with a 64-tap Kaiser windowed-sinc polyphase filter. It resamples 20 seconds of one channel from 44.1 to 48 kHz in 12.9 milliseconds. At 44.1 kHz the offline mix is sample-exact to float rounding with a maximum error of 3.4e-7, and at 48 kHz it reaches 101.0 to 106.9 dB up to 20 kHz against a 256-tap SciPy reference. Exported unity mixes match the sum of real 3:00 engine parts within 1.43e-7.
- **A 640-line phase-vocoder pitch shifter raised 0.5x SNR on a 6-harmonic tone from -10.2 dB to 50.2 dB.** It replaced the v0.1 granular pitch shifter and adds phase locking. In WebView2 it uses 55 milliseconds per second of audio, about 5.5% of a core, with a slowest block of 1.3 milliseconds out of 2.9 milliseconds. Drum-attack splices restored drum-hit rise times across 200 MUSDB clips at 0.5x from 2.00x down to 1.02x the original. WebView2 playout checks recorded 0 audio underruns at 1x, 0.5x, 0.75x, and 1.5x. Adding a 20-millisecond equal-power crossfade to A-B loops cut audible seam jumps on a real Creative Commons track from 46 of 91 seams down to 1 of 91.
- **Moving playhead updates out of React and cutting live SVG filters raised playback under 4x CPU throttle from 44.8 frames per second to 104 frames per second.** Early builds ran live SVG filters on every repaint and stored the playhead in React state. We precomputed outline geometry once, rasterised background textures to bitmaps after the first paint, and moved the tab onto a `<canvas>`. The table below compares the v0.1.1 and v0.3 release desktop apps in WebView2 on a 180-second mock track:

| Metric in release WebView2 app | v0.1.1 | v0.3 |
|---|---|---|
| Open a 3-minute track, 1x CPU | 5.4 to 5.7 seconds | 3.2 to 3.9 seconds |
| Main-thread busy time while playing, 1x CPU | 203 to 210 milliseconds per second | 32 to 43 milliseconds per second |
| DOM mutations while playing | 3,908 per second | 106 per second, 52 before wider waveforms |
| Frame rate and longest gap, 4x CPU throttle | 44.8 frames per second, 297-millisecond gap | 104 frames per second, 11 to 12 millisecond gap |
| Click to painted frame median, 4x CPU throttle | 100 milliseconds | 68 to 71 milliseconds |
| Play or pause to frame, 4x CPU throttle | 70 milliseconds | 18 to 19 milliseconds |

In browser preview comparisons between v0.3.1 and v0.3.2 on the same 180-second mock track, playback held at 102.6 to 103.3 frames per second. The Beta drum sheet used the lowest main-thread time of all views measured, at 121 to 123 milliseconds per second and 103 frames per second.

- **Vocal alignment cut median word-start error on generated singing from 0.955 seconds to 0.009 seconds clean, and 0.012 seconds with 15% bleed.** On 360 real acoustic solo takes from GuitarSet under CC BY 4.0, a solo-guitar best case, the draft guitar tab reached a note F1 of 0.843 on melodies and 0.726 on strummed chords. Chord detection reached 0.768 median overall, 0.913 on rock, 0.918 on singer-songwriter, and 0.493 on jazz voicings, and exact key matched 45% of takes.
- **Time signature detection got 18 of 18 generated bands right, including bar position.** It adds 0.70 to 0.76 seconds on a 3:00 mix and reports unclear on clicks, noise, or 6-second clips. An end-to-end 3:00 CUDA run in engine 0.3.2 finished in 54.4 seconds, with 41.7 seconds for separation, 1.77 GB peak GPU memory, and a 4/4 time signature. On 70 held-out 20-second generated drum grooves, seeds 0 to 69 at 50-millisecond tolerance, the signal-processing drum sheet reached kick, snare, and hi-hat F1 scores of 1.000, 1.000, and 0.981 clean. With light bass bleed those scores were 0.974, 0.924, and 0.969, and with heavy bleed they were 0.969, 0.729, and 0.956. On a 60-second track in the desktop app, the drum sheet job finished in 6.1 seconds.
- **In v0.4.1, a mute reaches the sound in 22 milliseconds instead of 86, and play after a pause in 33 instead of 76.** v0.4.0 suspended the audio engine 1.5 seconds into a pause, so every play had to wake it first, and mix changes faded over about 0.1 seconds. Toolshed no longer suspends the audio engine, and mix changes now take about 14 milliseconds. Measured in the Windows desktop app with `app/scripts/latency-check.mjs`, from the click to the change in the audio graph, median of 5. v0.3.2 took 92 and 33 milliseconds. Play along now lights each chord and note 60 milliseconds before it sounds, measured at 53 to 67 milliseconds ahead of the audio output.
- **Dark-mode contrast audits found 0 texts below WCAG AA.** The lowest measured contrast ratio in the desktop app was 4.64:1 in light mode and 4.79:1 in dark mode. In OKLab space under simulated protan, deutan, and tritan colour vision, the six part colours kept a minimum distance of 0.052 to 0.076 in dark mode against 0.009 to 0.043 in light mode.

### Testing

See [PROJECT_LOG.md](PROJECT_LOG.md) for dated results across four test layers.

- **Engine tests run with `uv run pytest`.** The suite includes Python tests on synthetic audio with network access blocked, so link and search tests run against fakes. Real model smoke tests run when weights are already cached.
- **Frontend tests run with `npm test`.** Vitest runs the TypeScript tests and skips an evaluation renderer that needs local audio clips. The suite checks mixer gains, export arithmetic, resampler golden samples, phase-vocoder pitch accuracy, chord shapes, keyboard shortcuts, state transitions, WCAG contrast and colour-vision token rules, and the Content Security Policy.
- **Rust tests run with `cargo test --workspace`.** The workspace tests check resampling, JSON contract parsing, first-launch setup pins and size calculations, redacted activity logging, runner process handling, and matching window background colours.
- **Browser and desktop checks run over Chromium DevTools Protocol.** `app/mock-engine/mock-engine.mjs` implements the command-line contract with generated tones so interface work does not wait for PyTorch. Scripts in `app/scripts/` drive the live app end to end, including `latency-check.mjs`, which times each click to the screen and to the sound, `e2e-cdp.mjs`, `practice-check.mjs`, `playalong-check.mjs`, `fix-check.mjs`, `library-check.mjs`, `a11y-check.mjs`, `narrow-check.mjs` at 320 pixels wide, `audio-thread-check.mjs`, `contrast-audit.mjs`, `theme-shots.mjs`, `perf-check.mjs`, and `fresh-install-check.mjs` on clean Windows installs. On v0.3.2, browser preview runs passed `theme-shots` at 71 of 71 across 16 light and dark screens and `a11y-check` at 31 of 31. Desktop runs with the real engine passed `e2e-cdp` at 64 of 64, `playalong-check` at 29 of 29, and `fix-check` at 43 of 43.

[PROJECT_LOG.md](PROJECT_LOG.md) tracks five gaps that automated checks do not cover:

- We have not scored the Beta drum sheet on real annotated drum recordings.
- Chromium DevTools Protocol cannot drive native operating-system file dialogs or Explorer and Finder drag-and-drop.
- Nobody has walked a live screen reader, NVDA or VoiceOver, through every screen.
- An Apple Silicon Mac still needs to confirm macOS dark-mode `NSAppearance` title bars and `WKWebView` drum sheet rendering.
- We have not run a blind listening test on full songs for separation quality.

### Building from source

This repository has two folders: `engine/`, documented in [engine/README.md](engine/README.md), and `app/`, documented in [app/README.md](app/README.md). You need [uv](https://docs.astral.sh/uv/), `ffmpeg` and `ffprobe` on your `PATH`, Node 24, stable Rust, and either Visual Studio 2022 Build Tools with "Desktop development with C++" on Windows or Xcode command-line tools on macOS.

```sh
cd engine
uv sync --frozen --no-default-groups --group dev --group cpu
uv run --no-sync pytest -m "not slow"

cd ../app
npm ci
npm test -- --maxWorkers=2
npm run typecheck
cd src-tauri && cargo test --workspace --locked -j 2 && cd ..

npm run tauri dev     # run in development using ../engine/.venv
npm run tauri build   # build the Windows .exe installer or macOS .dmg
```

For fast interface work without Python or a GPU, point `MUSIC_ENCODER_ENGINE` at `node mock-engine/mock-engine.mjs` or open the browser preview documented in [app/README.md](app/README.md).

Full architecture notes, benchmarks, and verification logs are in [docs/justification/README.md](docs/justification/README.md) and [PROJECT_LOG.md](PROJECT_LOG.md). Longer-term plans for sheet music, guitar fingering optimization, and custom source-separation research are in [docs/ROADMAP.md](docs/ROADMAP.md) and [research/README.md](research/README.md).

## Licence

Toolshed's own code in this repository uses the [MIT License](LICENSE). Third-party libraries, the bundled Shantell Sans font, and downloaded model weights keep their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Authorship

Arthur directs Toolshed. He chooses what Toolshed should do and tests builds on his machines. AI coding agents wrote the code, automated tests, and documentation under his direction, and separate agent sessions reviewed the work, as recorded in the git history.

[PROJECT_LOG.md](PROJECT_LOG.md) logs what each session built, which checks ran, and what stayed unverified. [docs/justification/README.md](docs/justification/README.md) marks each statement as measured, cited, or unmeasured.
