# Toolshed on Android and iPhone

*Plan written 2026-12-08 against Toolshed v0.4.0, branch `mobile-plan`. It merges three
independent takes on the same brief, [Opus](takes/opus.md), [Fable](takes/fable.md) and
[Gemini](takes/gemini.md), and then applies Arthur's answers from the same day: no store release
is planned, distribution is open source on GitHub only, his phone is a Samsung Galaxy Z Fold 7,
and he lives in Spain (EU). The takes are kept unchanged, so they still discuss store builds.
No phone was available: every phone figure below is either cited from someone else's measurement
or estimated from this laptop's, and none was measured on a phone.*

## The two-minute version

**Your Fold 7 can separate a song into the six parts by itself.** HT Demucs 6, the model the
desktop app uses without a graphics card, is 27 million weights and a 58 MB download. Taken out of
PyTorch, with the STFT done by ordinary code, it gives the same parts as the desktop engine (88 to
96 dB apart, measured in three separate proofs). On the Fold 7's Snapdragon 8 Elite processor, our
estimate is **1 to 2 minutes for a 3-minute song**. On the phone's GPU it could take under a
minute, but nobody has measured that yet. The phone has 12 GB of memory, and separation needs
about 2 to 3.3 GB with careful settings, so memory is comfortable on this phone. On a recent iPhone,
someone else measured the same network fast enough for 15 to 20 seconds per song. BS-RoFormer SW,
the desktop default with a graphics card, is 29 times more work per song and stays on the desktop.

**Licences are much simpler without a store.** The app is open source and published on GitHub. As
on the desktop, it never contains the model: the user downloads HT Demucs 6 from Meta's page by
tapping a button, after reading the same non-commercial note. One correction found on the way:
the Demucs author says the weights "are provided only for scientific purposes", which is stricter
than the "likely CC BY-NC" the repository records today. If a store version is ever wanted,
appendix C has the full licence and store analysis: no six-part model can go into a store app
today.

**Keep the React interface in Tauri 2, and move audio and the engine into Rust.** A web view can't
keep playing with the screen locked, and six decoded parts of a 3-minute song take 415 MB.
So the mixer, the clock and the phase vocoder move to a small native audio engine written once in
Rust, which keeps playing when you fold or unfold the phone mid-song. The Python engine becomes a
Rust library that runs ONNX models and writes the same `result.json` and Play along files the
interface already reads. The cover screen gets a one-column phone layout. The 8-inch inner screen
gets a two-pane layout close to the desktop's.

### The plan in one paragraph

Build one Tauri 2 app with a Rust core. Start on Android with your Fold 7, because an APK you
build yourself installs for free. Separate with HT Demucs 6 on the phone's processor first, then
try its GPU. Publish APKs on the GitHub releases page. Build the iPhone version from the same
source later. In Spain, the realistic routes are a free Apple account (reinstall every 7 days) or
the 99 USD a year programme, which also opens AltStore PAL. Songs come in through the file picker
and the share sheet. For YouTube, the cheapest route is Seal, a separate open-source Android app,
sharing the downloaded audio into Toolshed (section 5).

### Biggest risks

1. **Licences.** The model is only defensible as each user's own download for personal use. That
   holds for a free GitHub app; it doesn't hold for a store, a paid app or a server (appendix C).
2. **Heat on a foldable.** The Fold 7 throttles hard under sustained load: reviewers measured a
   45 % stability score in a GPU stress test. One song is fine. A queue of songs will slow down.
3. **The GPU paths.** A published Core ML export gave wrong results on an iPhone GPU and Neural
   Engine. We found and fixed a half-precision overflow that may explain it (section 3.2), but
   only a phone can confirm it.
4. **Tauri 2 on phones is younger than on desktops.** If the interface is slow in Android's web
   view, everything valuable sits in a Rust library with no interface, so a native interface could
   replace the web view without touching the core.
5. **Android sideloading rules are tightening.** From 2027 Google plans to require a registered
   developer behind every APK, including GitHub ones (section 6.1).

### What only the Fold 7 (or an iPhone) can answer

How long a song really takes on the processor and on the GPU, and how hot the phone gets. Peak
memory. Six parts in sync with the screen locked, over Bluetooth and through a call. Playback
continuing through a fold or unfold. The phase vocoder at 0.5x on the phone's audio thread. The
interface on both screens. The full list is in section 10.

### Questions still open for Arthur

1. Do you have a Mac, or access to one, for the iPhone build? Without one, the iPhone app can be
   built on GitHub's macOS runners and installed from Windows, but that path is clumsier
   (section 6.2).
2. Is the 99 USD a year Apple programme worth it to you, for year-long installs and AltStore PAL,
   or is a reinstall every 7 days acceptable?
3. YouTube on Android: is Seal plus the share sheet enough, or do you want links inside Toolshed
   itself, with the costs in section 5?
4. Should the repository's notices be corrected now to the Demucs author's stricter wording? That
   is a separate change to the desktop docs.

---

## 1. How this plan was made

The same brief went to three models working independently: Claude Opus 5.5 (this thread),
Claude Fable 5.2 at medium effort, and Gemini. Gemini was requested as the Orchestrator (Neon)
model, but the provider ran it as `gemini-flash-worker-agy`, a smaller model, so its take should be
read with that in mind. None saw the others' work.
Each wrote its own take, saved unchanged in [`takes/`](takes/), and ran its own proofs on this
laptop (Windows 11, Ryzen 9 8945HS, RTX 4050), saved in [`proofs/`](proofs/). The proofs
overlapped in time, so laptop timings may be up to 30 % slow (Fable measured that spread).
Arthur's answers came after the three takes and change the main path, as described above.

The labels follow the repository's rule:
- **measured** means run on this laptop, with the script named;
- **cited** means a source says so, with the link;
- **estimated** means our arithmetic or judgement, with the inputs shown.

## 2. Where the three takes agree and differ

All three takes were written before Arthur's answers, so all three still plan a store build. Read
them for the reasoning; this plan supersedes their recommendations.

### 2.1 What all three found independently

- **HT Demucs 6 is the only six-part model that fits on a phone.** BS-RoFormer SW, SCNet XL and
  the Mel-Band RoFormers are 13 to 30 times more work and stay on the desktop.
- **The STFT and inverse STFT stay outside the exported network,** done by ordinary code. All three
  exports match PyTorch at 88 to 96 dB.
- **Dynamic int8 quantisation is broken** for this network (2.6 to 13.7 dB, and slower).
- **Memory is about 2 to 3.3 GB with ONNX Runtime's memory pool off,** and up to 5 to 6 GB with
  the defaults.
- **Tauri 2 with a Rust core and native audio,** not the web view's Web Audio. No React Native or
  Flutter rewrite.
- **No FFmpeg on phones;** the operating system's decoders or Symphonia instead.
- **No YouTube links in a store build,** and the desktop tunnel stays optional.
- **Licences are the hardest problem.** Every take ranked them first.

### 2.2 Where they differ, and why

| question | Opus | Fable | Gemini | this plan |
|---|---|---|---|---|
| separator for a distributed build | Spleeter, the only weights with a stated MIT licence | SCNet base: better quality, but trained on MUSDB18, which is non-commercial | Spleeter on the phone, plus a paid cloud tier with Meta's SAM Audio | none of these: Arthur's answer makes HT Demucs 6, downloaded by the user, the default. The comparison moves to appendix C |
| iPhone, 3-minute song | 15 to 20 s, Core ML on the processor (cited measurement) | 20 to 60 s | 25 to 55 s on the GPU | the cited figure, since it is the only measurement on an iPhone |
| mid-range Android, 3-minute song | 3 to 4 min | 2 to 5 min | 60 to 110 s on GPU, 140 to 240 s on the processor | 2 to 5 min on the processor; the Fold 7 gets its own estimate (section 4.2) |
| iPhone runtime | Core ML on the processor first, because a published GPU export gave wrong results | Core ML | Core ML on the Metal GPU, since the Neural Engine falls back on some layers | processor first, GPU after the fp16 fix is checked on a phone |
| library format | AAC or Opus, smallest | not settled | 16-bit FLAC | **FLAC**: Gemini measured that lossy parts no longer add back up to the mix (section 3.6) |
| fp16 | NaN at first; fixed by writing the element count in as a constant (54.8 dB) | the conversion tool's file didn't load | same root cause found separately; fixed by moving the normalisation to the host (62.94 dB) | Gemini's fix: cleaner and more accurate |
| BS-RoFormer SW work per song | 158 TFLOP, 29x HT Demucs 6 | | 102.5 TFLOP, 18.5x | either way it is off the phone; the two counting tools count attention differently, and both measured about a minute per chunk on the laptop's processor |

Two of Gemini's suggestions don't hold up:
- **Shorter 3.9 s chunks to save memory on small phones.** HT Demucs pads every window to its
  trained 7.8 s length (engine.md section 4), so shorter chunks cost the same memory and more time.
- **A paid cloud tier with SAM Audio.** The brief keeps cloud to an appendix, Arthur has ruled out a
  store, and SAM Audio's licence for commercial separation is uncertain. It stays out of the plan.

Gemini also wrote "`max(devicePixelRatio, 2)`" to cap canvas size; the cap needs `min`. Its
phone memory estimates (0.7 to 1.6 GB) are lower than any measurement on the laptop, which never
went below 2 GB for one window, so this plan uses the measured figures.

**The memory incident.** Gemini's memory tests of BS-RoFormer SW and Mel-Band RoFormer reached
21 GB each with ONNX Runtime's defaults. Another inline test was killed at 13 GB and climbing, after
two earlier runs (73 GB and 38 GB) had crashed the laptop. Opus's first proof peaked at about 9 GB.
From then on, every proof ran alone, on short clips, under 8 GB, and full-song memory was worked out
on paper from the per-window figures. None of the phone conclusions depend on the runs that were
killed.

### 2.3 The best idea from each

**Fable**
- Tauri's shell can't start a sidecar process on a phone, which settles the Python question.
- Stream the parts from disk instead of holding six decoded parts in memory.
- The Demucs author's own words, "provided only for scientific purposes", are stricter than the
  repository's notices.
- Apple- and Google-hosted model downloads, the S23 Ultra GPU measurement, and syncing a library
  through the user's own iCloud Drive or Google Drive with no project server.

**Gemini**
- The storage proof: 16-bit FLAC keeps the parts adding up to the mix at 77.7 dB, while AAC and
  Opus drop that to 23 to 27 dB (`proofs/gemini/proof3_mobile_storage.py`).
- Thermal pacing: read the phone's thermal headroom between windows and slow down before the system
  does.
- Checkpointed windows, so a separation interrupted by the system resumes where it stopped.
- Excluding the parts from iCloud backup, and a storage manager that deletes the audio of a song
  but keeps its chords, tab and lyrics.
- Touch fixes for the interface: replace double-click, 44 pt and 48 dp touch targets, landscape for
  the tab and drum sheet.
- Measured Basic Pitch at 1.67 s for a 3-minute song, and Moonshine v2 as an MIT alternative for
  lyrics on Android.

**Opus**
- The cited iPhone 17 Pro measurement: 0.35 s per window on the processor.
- The fp16 root cause, found at the same time as Gemini.
- The measured cost of BS-RoFormer SW, the EU sideloading routes and the Fold 7 analysis.

## 3. Separation on a phone

### 3.1 What exists already (cited)

| evidence | what it shows | source |
|---|---|---|
| Logic Pro for iPad | Apple separates vocals, drums, bass, guitar, piano and other on the device, on M1 or later iPads | [Apple newsroom](https://www.apple.com/newsroom/2025/05/logic-pro-amplifies-beat-making-on-mac-and-ipad-with-advanced-new-capabilities/) |
| Apple Music Sing, djay Neural Mix | real-time vocal or stem separation on iPhones from the A13 on, with private models | [Apple](https://support.apple.com/en-gb/127940), [Algoriddim](https://help.algoriddim.com/hc/en-us/articles/11640778952220) |
| HT Demucs Core ML export, iPhone 17 Pro | 0.35 s per 7.8 s window on the CPU, 657 MB peak. The GPU's output was wrong and the Neural Engine overflowed in float16 | [metronitor-htdemucs-coreml](https://huggingface.co/t4t2k1m/metronitor-htdemucs-coreml), one anonymous source |
| HT Demucs 4-part, LiteRT on a Galaxy S23 Ultra GPU (Snapdragon 8 Gen 2) | a 60 s clip in 20.9 s, 1.93 GiB peak; about 63 s for 3 minutes | [soniqo/HTDemucs-Android](https://huggingface.co/soniqo/HTDemucs-Android) |
| A Flutter port of htdemucs | Android peak memory 5 GB with ONNX Runtime defaults, 2.2 GB after tuning; an iSTFT inside the graph cost 1.75 s per window | [newagedevs](https://newagedevs.com/blog/music-separation-on-a-phone) |
| Mel-Band RoFormer vocals, iPhone 17 Pro GPU | an 8 s chunk in 1.23 s | [MelBandRoformer-Vocal-CoreAI](https://huggingface.co/mlboydaisuke/MelBandRoformer-Vocal-CoreAI) |

### 3.2 What the proofs measured on this laptop

Two takes ran the same experiment separately and agree:

| | Opus ([proofs](proofs/)) | Fable ([proofs/fable](proofs/fable/RESULTS.md)) |
|---|---|---|
| exported network against PyTorch | 88.0 dB | 96.4 dB |
| file size, fp32 / fp16 | 114.6 / 57.8 MB | 109.3 / 52.3 MB |
| work per window, per 3-minute song | 178 GFLOP, 5.5 TFLOP (31 windows) | |
| ONNX Runtime CPU, seconds per window at 1 / 4 / 8 threads | 5.47 / 2.20 / 1.61 | 3.95 / 1.89 / 1.48 |
| a 3-minute song, 4 threads | 68 s (extrapolated) | 64.5 s (whole song) |
| peak memory, default / memory pool off | 4.8 / 2.0 GB (one window) | 5.7 / 3.3 GB (whole song); PyTorch 1.66 GB |
| int8, every layer | broken (2.6 dB), 4 to 5x slower | broken (13.7 dB), 6x slower |
| int8, transformer layers only | | 61 MB, 42.4 dB from fp32, about the same speed |
| fp16 arithmetic | NaN at first; fixed (below) | the conversion tool's file didn't load |

**The half-precision overflow, found and fixed.** The published weights are already exact fp16
values, so storing them in half precision loses nothing. Computing in half precision gave NaN at
first. The cause was a single number: to compute a standard deviation, the exported graph counts
the spectrogram's elements (2,752,512) and turns that count into a float, and the largest number
half precision can hold is 65,504. With the count written in as a constant and only the statistics
kept in full precision, the parts come out 54.8 dB from full precision, an error far below hearing
(`proofs/htdemucs_fp16.py`, variant C). This probably also explains the published Neural Engine
failure ("float16 overflow"), and it matters for phone GPUs and NPUs, which are fastest in half
precision. Only a phone can confirm it.

Gemini found the same cause on its own and fixed it differently: it moves the two standardisation
steps out of the network, next to the STFT, so the network never computes the count at all
(`HTDemucsNormCore`). That gave 62.94 dB from full precision with a 55 MB file, better than our
54.8 dB and with no graph surgery (`proofs/gemini/proof2_onnx_mobile.py`). **The plan adopts
Gemini's version.** Its proof also measured ONNX Runtime alone, without PyTorch in the same process:
2.39 GB peak with the defaults and 2.28 GB with the memory pool off for one window, and only the
second setting gives the memory back afterwards (307 MB after the run).

### 3.3 Estimates for a 3-minute song

| phone | path | estimate | how |
|---|---|---|---|
| **Galaxy Z Fold 7** | ONNX Runtime, processor | **1 to 2 min** | section 4.2 |
| Galaxy Z Fold 7 | GPU (LiteRT or ExecuTorch), fp16 | maybe 30 to 60 s | section 4.2; unmeasured anywhere |
| iPhone 17 Pro | Core ML, processor only | 15 to 20 s | cited 0.35 s per window x 31, plus about 2 s of STFT, inverse STFT (51 ms per window, measured by Fable) and decoding |
| iPhone 17 Pro | ONNX Runtime, processor | 40 to 60 s | the laptop's measured time scaled by Geekbench 6 scores |
| mid-range Android (Galaxy A56, Pixel 9a) | ONNX Runtime, processor | 2 to 5 min | 1.5 to 1.6 s per window x a Geekbench ratio of 3.3 to 3.5, x 31 windows, plus throttling |

**Asking for fewer parts saves nothing.** HT Demucs 6 computes all six outputs in one pass.

**BS-RoFormer SW** is 174.7 million weights and 158 TFLOP per 3-minute song, 29 times HT Demucs 6
(measured, `proofs/roformer_cost.py`). On the Fold 7's processor that is roughly half an hour per
song (estimated), with the phone hot the whole time. Its quality reaches the phone through the
desktop (appendix A), not on the device.

### 3.4 Runtimes

| | first choice | then |
|---|---|---|
| Android (the Fold 7) | ONNX Runtime on the processor, through its Rust bindings, with the memory pool off | the Adreno GPU through LiteRT or ExecuTorch (Vulkan) in fp16, with the overflow fix; later perhaps Qualcomm's NPU through ONNX Runtime's QNN provider, since the Fold 7 is a Snapdragon phone |
| iPhone | Core ML on the processor, converted from the same cut network (the conversion needs a Mac) | the GPU or Neural Engine with the fp16 fix, after checking the output |
| skip | NNAPI (deprecated in Android 15), dynamic int8 | |

Whatever runs, the app checks itself on the first run on each phone: it separates a short
generated mix and confirms the parts add back up to it, the same test the engine already uses.

### 3.5 Heat, battery, leaving the app

One song costs a few percent of battery at most (estimated, 1 to 2 minutes at a few watts).
Android allows a `mediaProcessing` foreground service for 6 hours a day
([Android docs](https://developer.android.com/develop/background-work/services/fgs/timeout)), so a
separation keeps going with the screen off or in another app, with a progress notification.
iOS 26's continued-processing task keeps a user-started job alive in the background. Its GPU
access seems to be iPad-only ([forum](https://developer.apple.com/forums/thread/816774)), and one
developer saw processor work run 4 to 5 times slower there
([forum](https://developer.apple.com/forums/thread/807957)).

Two habits from Gemini's take, both cheap to build in from the start:
- **Pace by temperature.** Between windows, read the thermal headroom (`PowerManager.getThermalHeadroom()`
  on Android, `ProcessInfo.thermalState` on iOS). When it gets high, use fewer threads or pause for
  a second or two, instead of letting the system throttle the whole phone.
- **Checkpoint each window.** Write each finished window to disk, so a separation stopped by the
  system, a call or the 6-hour limit resumes where it stopped instead of starting again.

### 3.6 Storage and memory while playing

The desktop keeps 32-bit float WAV parts, about 500 MB for a 4-minute song. On a phone, the
library keeps **16-bit FLAC parts**. Gemini's proof measured why lossy formats don't fit: with AAC
or Opus, each part loses detail and the six parts no longer add back up to the mix (23 to 27 dB),
while 16-bit FLAC keeps them at 77.7 dB, the same as 16-bit WAV
(`proofs/gemini/proof3_mobile_storage.py`). The engine's own check, that the parts add up, would
fail on lossy parts. The same proof measured 28 MB for the six parts of a 3-minute generated test
song. Real music compresses less, so expect roughly 60 to 110 MB per song (Gemini's estimate,
unmeasured on real songs). A library of 50 songs is then 3 to 5 GB, which is why the app needs a
storage manager: it shows the space per song and can delete a song's audio while keeping its
chords, tab and lyrics. On iPhone, the parts folder is excluded from iCloud backup, since the parts
can be made again.

Fable suggested streaming the parts from disk in small blocks instead of decoding all six into
memory. That keeps playback memory at a few megabytes instead of 415 MB, and the plan adopts it.
FLAC decodes fast enough for that: six parts of 3 minutes in 0.6 s on the laptop (measured by
Gemini).

## 4. The Galaxy Z Fold 7

### 4.1 The phone (cited)

| | |
|---|---|
| chip | Qualcomm Snapdragon 8 Elite for Galaxy, the same as the Galaxy S25 series ([TechRadar](https://www.techradar.com/phones/samsung-galaxy-phones/samsung-galaxy-z-fold-7-specs), [GSMArena](https://www.gsmarena.com/samsung_galaxy_z_fold7-13826.php)) |
| memory | 12 GB; 16 GB on the 1 TB model ([TechRadar](https://www.techradar.com/phones/samsung-galaxy-phones/samsung-galaxy-z-fold-7-specs)) |
| inner screen | 8.0 inches, 1968 x 2184 pixels, 120 Hz, nearly square ([GSMArena](https://www.gsmarena.com/samsung_galaxy_z_fold7-13826.php)) |
| cover screen | 6.5 inches, 1080 x 2520 pixels, 21:9 ([GSMArena](https://www.gsmarena.com/samsung_galaxy_z_fold7-13826.php)) |
| battery | 4,400 mAh ([TechRadar](https://www.techradar.com/phones/samsung-galaxy-phones/samsung-galaxy-z-fold-7-specs)) |
| Geekbench 6 | about 2,900 single-core, 8,400 to 9,200 multi-core in reviews ([Gizmochina](https://www.gizmochina.com/?p=699859), [Mobilissimo](https://www.mobilissimo.ro/articole-telefoane/samsung-galaxy-z-fold7-benchmarks)) |
| sustained load | "throttled" under sustained workloads; 45.4 % stability in 3DMark's Wild Life stress test ([HotHardware](https://hothardware.com/reviews/samsung-galaxy-z-fold7-review?page=2)) |

### 4.2 Estimates for this phone (estimated)

- **Processor, ONNX Runtime.** Per core, the Fold 7 is a little faster than this laptop (Geekbench
  single-core about 2,900 against about 2,600). Across all cores it is about two thirds as fast
  (8,400 to 9,200 against 12,900 to 13,300). Scaling the laptop's measured 1.5 to 1.6 s per window
  at 8 threads by that ratio gives 2.2 to 2.5 s per window, so 68 to 78 s for the 31 windows of a
  3-minute song. Allowing for the throttling the reviews measured, **1 to 2 minutes** per song.
- **GPU.** The only published phone GPU run of HT Demucs is 63 s per 3 minutes on a Snapdragon
  8 Gen 2 (S23 Ultra), in fp32, for the 4-part model. The Fold 7's chip is two generations newer,
  and fp16 with the overflow fix should help, so **maybe 30 to 60 s**. That figure is a guess with
  no measurement behind it on this chip.
- **Memory.** The lean ONNX Runtime settings needed 2.0 to 3.3 GB on the laptop (measured). On a
  12 GB phone that leaves plenty of room for the system and the interface (judgement; Android has
  no hard per-app ceiling like iOS, but its low-memory killer picks the largest background apps
  first, so separation must run as a foreground service).
- **Heat.** One song should finish before throttling bites much. Three songs in a row will slow
  down, which is why the app separates one song at a time and shows honest progress.
- **App size.** The app itself is roughly 20 to 40 MB with ONNX Runtime; the model is a 58 MB
  download on first use (estimated, plus measured model size).

### 4.3 Two screens, and unfolding mid-song

The two screens want different layouts, and the app should pick by window width, not by device:

- **Cover screen (6.5 inches, tall and narrow): the phone layout.** One column, the player bar
  pinned at the bottom with play, speed and the loop. Below the track's name, the mixer as a list
  of big rows: tap a part to mute it, long-press to solo, drag for volume. Play along (chords,
  lyrics, the tab) is a separate full-screen view, one swipe away.
- **Inner screen (8 inches, nearly square): close to the desktop layout.** Two panes side by side:
  the mixer and practice controls on one side, Play along (chord strip, lyrics, tab or drum sheet)
  on the other. Waveforms get room again. This is where practising with a tab open makes sense.
- **Half-folded on a table (Samsung's Flex mode): a later extra.** The top half shows the chords,
  lyrics or tab; the bottom half shows the mixer and transport. Android reports the fold's
  position, so the layout can split along it.

On both screens, the interface needs the touch fixes from Gemini's take: double-click (used today
to reset a part's volume) becomes a reset button or a long-press; every control is at least 48 dp
(44 pt on iPhone); turning the cover screen sideways gives the tab or drum sheet the full width;
and the canvases cap their pixel density at 2x, so a sharp screen doesn't triple their memory.

**Unfolding mid-song.** Android's guidance is plain: "An app stops and restarts as it transitions
from one screen to another when a device folds or unfolds", and "the app must preserve and restore
its state seamlessly" ([Android docs](https://developer.android.com/guide/topics/large-screens/learn-about-foldables)).
The plan handles it in two layers:
1. **The music doesn't stop.** Playback lives in the Rust audio engine inside a media foreground
   service, not in the screen, so a fold, an unfold or even a restarted activity doesn't touch the
   audio. This is one more reason to take audio out of the web view.
2. **The screen doesn't reset.** The Android activity declares that it handles size changes itself
   (`android:configChanges` with `screenSize|smallestScreenSize|screenLayout|orientation`), so the
   web view just gets a resize event and the React layout switches between one and two columns.
   Tauri's generated manifest needs checking for this. The playhead, the open view and the scroll
   position live in the app's state (and in the Rust core), so a full restart would still come back
   to the same place.

## 5. YouTube on the Android build

The question is whether the APK you install yourself can keep links, the way Seal does. It can,
but it costs more than it looks:

| cost | what it means |
|---|---|
| a Python runtime inside the app | yt-dlp is Python. youtubedl-android bundles "yt-dlp executable and python 3.8" ([repo](https://github.com/yausername/youtubedl-android)), tens of MB more in the APK (not stated; estimated) |
| a JavaScript runtime too | since yt-dlp 2025.11.12, YouTube needs an external JavaScript runtime, Deno by default ([yt-dlp issue 15012](https://github.com/yt-dlp/yt-dlp/issues/15012)). Deno has no official Android build. Seal users have hit "No supported JavaScript runtime could be found" ([Seal issue 2543](https://github.com/JunkFood02/Seal/issues/2543)). Another runtime (QuickJS) would have to be built and bundled |
| the licence changes | youtubedl-android is GPL-3.0 ([LICENSE](https://github.com/yausername/youtubedl-android/blob/master/LICENSE)). An APK that includes it must be distributed under GPL-3.0 as a whole. The source is open anyway, but Toolshed's own MIT licence would no longer describe the Android download. Building on Chaquopy (MIT) instead avoids that, with more work |
| constant upkeep | YouTube breaks yt-dlp every few weeks. The app needs its own "update yt-dlp" button, which downloads code. That is fine outside the stores, but it is ongoing work |
| YouTube's terms | downloading breaks YouTube's terms of service, as on the desktop today |

**Recommendation: don't build it in.** Use Seal (GPL, on F-Droid and GitHub), which already solves
all of the above and is maintained by others. Toolshed accepts the audio file through Android's
share sheet. The flow is: in Seal, paste the link and download the audio; tap share, then
Toolshed; separation starts. Toolshed's own search by artist or title (Deezer) can still find the
right YouTube upload and hand its link to Seal, so the search keeps most of its value. If Seal
ever stops being enough, building links in is a contained later project, with the costs above.

## 6. Distribution on GitHub

### 6.1 Android

The APK is built by GitHub Actions and attached to each release, signed with one release key kept
as a repository secret (losing that key means users must uninstall to update). Installing it means
allowing installs from the browser or file manager once.

Google's developer verification changes this. It started in Brazil, Indonesia, Singapore and
Thailand on 2026-09-30 and is planned worldwide for 2027. Every APK on a certified phone, including
GitHub downloads, will need a verified developer behind it: a free account limited to small
distribution (50 devices), 25 USD with identity documents, or users going through an "advanced
flow" with a one-day wait ([Google FAQ](https://developer.android.com/developer-verification/guides/faq),
[F-Droid's open letter](https://f-droid.org/2026/02/24/open-letter-opposing-developer-verification.html)).
For Arthur's own phone, installing from his own computer with `adb` is the case Google says stays
open; check that before 2027.

F-Droid is possible later. The app is free software, and F-Droid would likely mark it with a
"NonFreeAssets" anti-feature because it downloads non-free weights
([F-Droid anti-features](https://f-droid.org/docs/Anti-Features/)).

### 6.2 iPhone, from Spain

| route | what it allows | cost | source |
|---|---|---|---|
| **Xcode with a free Apple account** | your own build on your own iPhone. Up to 3 apps per device and 3 devices; "Provisioning profiles ... will expire 7 days from issuance", then you rebuild and reinstall | free, but needs a Mac | [Apple, compare memberships](https://developer.apple.com/support/compare-memberships/) |
| no Mac: GitHub's macOS runners build an unsigned app, then AltStore Classic or Sideloadly install it from Windows with the free account | the same 7-day limit | free; clumsier, and those tools are third-party (not checked for 2026) | |
| **Apple Developer Program** | year-long installs on your own devices, TestFlight for friends | 99 USD a year | [Apple Developer Program](https://developer.apple.com/programs/) |
| **AltStore PAL** (EU, Japan, Brazil) | anyone in the EU installs it from AltStore PAL. You host the app yourself and publish a "source" file. You "still submit apps through App Store Connect using your paid Apple Developer account" and "still need to submit your app(s) to Apple for Notarization" | 99 USD a year; no AltStore fee mentioned. Apple's 5 % commission applies only to sales, so a free app appears to owe nothing | [AltStore FAQ](https://faq.altstore.io/developers/distribute-with-altstore-pal), [Apple EU page](https://developer.apple.com/support/apps-in-the-eu/) |
| **Web Distribution** (install from your own website) | needs a developer who meets one of Apple's criteria: a fee waiver (nonprofits, schools, governments), a Dun & Bradstreet risk score, a 1 million USD letter of credit, a financial audit, outside funding, or a million installs | out of reach for an individual | [Apple, Web Distribution](https://developer.apple.com/support/web-distribution-eu) |

Apple's new EU terms took effect on 2026-10-01: the per-install Core Technology Fee was replaced by
a 5 % Core Technology Commission on "sales of paid apps and digital goods or services"
([Apple newsroom](https://www.apple.com/newsroom/2026/08/apple-announces-changes-for-apps-in-the-european-union/)).
No page says in so many words that free apps are exempt. Notarisation is required for every
app distributed outside the App Store. Its rules are a subset of the App Store's, and the plan
assumes the link analysis of appendix C doesn't matter because the iPhone build has no links anyway.

**For Arthur:** start with Xcode and the free account if a Mac is at hand, accepting the weekly
reinstall. If the iPhone version becomes something other people use, the 99 USD programme plus
AltStore PAL is the realistic way to share it in the EU.

## 7. Framework and audio

**Tauri 2 mobile keeps the interface; audio moves to Rust.**

| option | reused | rewritten | verdict |
|---|---|---|---|
| **Tauri 2 mobile + Rust core** | the React interface, its state and most of its tests, the design system, `toolshed-pcm` | the mixer as native audio, the phone and foldable layouts, two thin Swift and Kotlin plugins | **recommended** |
| Swift and Kotlin | the Rust core | the interface, twice | the fallback if the web view is too slow |
| React Native | some TypeScript logic | every screen and the audio | no |
| Flutter | the Rust core | everything, in Dart | no |

The facts behind it:
- Tauri's shell plugin on phones "only allows to open URLs" ([docs](https://v2.tauri.app/plugin/shell/)).
  No framework can bring the Python engine along.
- WebKit suspends Web Audio in a backgrounded WKWebView
  ([WebKit 237878](https://bugs.webkit.org/show_bug.cgi?id=237878)), and an `AudioContext` can stay
  silent after a phone call while reporting "running"
  ([forum](https://developer.apple.com/forums/thread/121822)).
- The web view's process on an iPhone 17 Pro was killed at 2,048 MB, and the increased-memory
  entitlement doesn't apply to it ([forum](https://developer.apple.com/forums/thread/834805)).
- The phase vocoder costs 47 to 58 ms per second of audio on the laptop (app.md sections 32 and
  40). The Fold 7's cores are about as fast, so about 5 % of one core (estimated); a mid-range
  phone would need 10 to 12 %. That is affordable on a dedicated audio thread, but not next to a
  web view's garbage collector.
- Playback has to survive folding, the screen locking and calls, which only native audio
  services do reliably.

**What the Rust audio engine does:** it reads the six parts from disk in blocks and mixes them in
one audio callback, which keeps them in sync. It runs the phase vocoder, the limiter, the loop and
the count-in, ported one to one from TypeScript, with the existing tests as the specification. It
plays through AAudio on Android and CoreAudio on iOS (through `cpal` or Oboe), and sends the
playhead to the interface a few dozen times a second. It owns background playback and the
lock-screen controls through a media-playback foreground service on Android and the audio
background mode on iOS. The web view keeps layout, the chord strip, lyrics, the tab and drum
canvases, and the waveforms.

## 8. The engine without Python

The contract stays: the Rust engine writes the same `result.json` and `playalong/*.json`, so the
interface doesn't change. Only the transport changes, from a command-line process to a library
called in-process with the same progress events. The Python engine becomes the reference. For each
piece, it runs on the generated test signals that already exist (`synth.py`,
`playalong/testsignals.py`) and writes golden files that the Rust port must match, the way
`resample.golden.json` already works.

| order | piece | on the phone | effort |
|---|---|---|---|
| 1 | decode and resample | Android's MediaExtractor and MediaCodec (AVFoundation on iOS), or Symphonia (Rust); `toolshed-pcm` is already Rust. No FFmpeg | small |
| 1 | separation | the cut ONNX network; STFT, inverse STFT and overlap-add in Rust (`realfft`, a port of `chunking.py`); parts streamed to disk | medium; memory tuning is the unknown |
| 2 | loudness, part activity | `ebur128` crate (MIT), plain arithmetic | small |
| 2 | tempo, beats, key, time signature | a port of the librosa steps used (onset strength, beat tracking, chroma), or Beat This! (MIT code and weights) as ONNX for beats | large, the biggest rewrite |
| 3 | chords, sections | the engine's own templates and rules | small after the chroma |
| 3 | tabs | Basic Pitch (Apache-2.0) stays ONNX (1.67 s for 3 minutes on 4 laptop threads, measured by Gemini); its post-processing and the fretting search move to Rust | medium |
| 3 | drum sheet | the engine's own factorisation, ported | medium |
| 4 | lyrics | lrclib.net as on the desktop; for the words' timing, Whisper through whisper.cpp with a small model on Android (or Moonshine v2, MIT, if its English model card confirms that licence), Apple's on-device SpeechAnalyzer on iPhone | medium |
| 5 | fixing a part (`rework`) | needs a second model on the phone | medium, last |

A side benefit: once the analysis exists in Rust, the desktop app could drop most of its
1.4 to 5.1 GB Python install. That's a separate decision.

## 9. Roadmap

Effort is in weeks of agent-directed work at the pace the desktop app was built, estimated with
low confidence until phase 0 is done.

| phase | what | weeks | done when |
|---|---|---|---|
| 0. Spikes on the Fold 7 | the Tauri shell with the current interface on both screens; one song through the ONNX network on the processor (time, memory, heat); a bare Rust player mixing six files in sync with the screen locked and through a fold and unfold | 2 | the three unknowns (memory and speed, the web view, locked-screen and fold continuity) have measured answers. Any of them can change this plan |
| 1. MVP on Android | file or share in, the HT Demucs 6 download, separation on the phone in a foreground service with checkpoints and thermal pacing, a FLAC library with a storage manager, mixer (mute, solo, volume), speed with pitch kept, A-B loop, background audio and lock-screen controls, cover-screen layout | 6 to 8 | a song practised end to end on the Fold 7 with no network; the parts add up to the mix; no dropout in 10 minutes of locked-screen playback; music continues through an unfold |
| 2. Practice parity | tempo, beats, metronome and count-in, key and transpose, chords, sections, waveforms, export through the share sheet, the inner-screen two-pane layout | 4 to 6 | the golden tests pass; chords and sections match the desktop on the same song |
| 3. Play along | guitar and bass tabs, drum sheet, lyrics | 4 to 6 | the Play along checks pass on the phone |
| 4. GitHub releases | signed APK built by GitHub Actions, licence screen, the model's warning, release notes; the GPU path on the Fold 7 if phase 0 showed it's worth it | 1 to 2 | an APK from the releases page installs and works on a clean phone |
| 5. iPhone | the iOS shell, Core ML conversion, CoreAudio output, an iPhone layout | 3 to 5 | the same checks on an iPhone |
| later | Flex mode layout, Qualcomm NPU, links built in (section 5), the team's own clean-data model | open | |

Phases 0 to 4 add up to about 17 to 24 weeks for Android, then 3 to 5 for iPhone.

## 10. What needs a real phone

On the Fold 7 first, then an iPhone:
1. Separation time for a 3-minute song with HT Demucs 6, on the processor and on the GPU.
2. Peak memory during separation, and whether Android kills the app when other apps are open.
3. Heat and slowdown over three songs in a row, and battery per song.
4. Separation continuing in a foreground service with the screen off.
5. The GPU and NPU paths: do they convert, are the parts right (with and without the fp16 fix),
   how much faster are they.
6. The React interface in Android's web view: frame rate while playing, the canvases, the
   hand-drawn textures, touch latency, on the cover screen and the inner screen.
7. Six parts in sync from the Rust engine with the screen locked, over Bluetooth, through a call,
   a headphone unplug, and a fold or unfold.
8. The layout switching between one and two columns when the phone is unfolded mid-song, with
   nothing reset.
9. The phase vocoder at 0.5x on the phone's audio thread, with no dropouts.
10. The share sheet with real files: from Seal, a browser download, Files, a chat app, a cloud
    drive.
11. Real sizes of the FLAC library on real songs, and behaviour when the phone is nearly full.
12. The model download on mobile data and over a dropped connection.
13. Separation quality by ear on the phone against the desktop, for every converted or fp16
    variant.
14. On iPhone: Core ML on the processor, GPU and Neural Engine, memory against the system's
    limits, and the 7-day install cycle.

## Appendix A: a tunnel to your own desktop

The desktop app could gain an optional "serve to my phone" switch: a small HTTPS server that takes
a file and returns the parts, paired by a QR code holding a random key. It works on the home Wi-Fi,
or through a tunnel the user starts only when needed (Cloudflare Tunnel, Tailscale Funnel), never
an always-on VPN. This brings BS-RoFormer quality, and YouTube links, to the phone for people who
own a GPU. It needs an HTTP front end for the engine, which is a command-line program today. The
contract already keeps the interface and the engine apart. Not needed for the MVP.

## Appendix B: accounts and a cloud store (short)

A GPU server could separate songs for phones that can't, and sync a library between devices.
Separation itself is cheap: BS-RoFormer SW takes about 20 s per song on this laptop's GPU, so
roughly a cent per song on a rented GPU (estimated). The other costs are bigger:
- running the models as a service for others is plainly commercial use of non-commercial weights;
- users' songs uploaded and stored make the project a host of copyrighted audio, and a shared cache
  of separated songs is distribution;
- "local files never leave your computer" stops being true, and accounts bring GDPR duties;
- someone has to pay, which means quotas or a subscription.

Open questions for a separate thread: who pays; which model would even be legal on a server;
whether stems are deleted after download; and whether library sync could go through the user's own
Google Drive or iCloud Drive with no project server at all (Fable's idea, and the cheapest answer).

## Appendix C: if a store release is ever wanted

Not the plan today. Kept so the work isn't lost if that changes.

### C.1 What the stores allow

| | Apple App Store | Google Play |
|---|---|---|
| links and yt-dlp | 5.2.3: no "ability to save, convert, or download media from third-party sources (such as Apple Music, YouTube, SoundCloud, Vimeo, etc.) without explicit authorization" ([guidelines](https://developer.apple.com/app-store/review/guidelines/)). Rejected | IP policy: no "streaming apps that allow users to download a local copy of copyrighted content without authorization" ([policy](https://support.google.com/googleplay/android-developer/answer/9888072)). Rejected |
| downloading model weights | allowed: weights are data and 2.5.2 is about code. Core ML documents compiling a downloaded model; Apple can host the files as asset packs ([docs](https://developer.apple.com/help/app-store-connect/manage-asset-packs/overview-of-apple-hosted-asset-packs/)) | allowed; Play can host models up to 1.5 GB ([docs](https://developer.android.com/google/play/on-device-ai)) |
| synced lyrics from lrclib | the lyrics belong to their publishers; a risk in a store app | same |
| accounts | 99 USD a year | 25 USD once, then a 14-day closed test with 12 testers |

### C.2 Which separation models could ship

A model has three licences: the code, the trained weights and the training data. The weights can't
be freer than the data they learned from. This is a careful reading, not legal advice.

| model | parts | weights | training data | free store app | paid app |
|---|---|---|---|---|---|
| HT Demucs 6 | 6 | "provided only for scientific purposes" ([issue 327](https://github.com/facebookresearch/demucs/issues/327)) | Meta's internal set | no | no |
| BS-RoFormer SW | 6 | none ("license: unknown") | undisclosed | no | no |
| SCNet, Open-Unmix `umxhq` | 4 | MIT from their authors | MUSDB18-HQ, "academic purposes" only | lower risk, not no risk | no |
| **Spleeter** | 2, 4 or 5 (piano, no guitar) | "source code and pre-trained models are available on github and distributed under a MIT license" ([JOSS paper](https://joss.theoj.org/papers/10.21105/joss.02154.pdf)); the README only covers the code, and [issue 898](https://github.com/deezer/spleeter/issues/898) about the weights has had no answer since 2024 | Deezer's own catalogue | yes | probably; get it confirmed in writing |
| AudioShake SDK | 4+ | commercial contract; runs on iOS and Android ([docs](https://developer.audioshake.ai/sdk/overview)) | | with a contract | with a contract |
| the team's own model | any | its own | data with known rights | yes | yes |

Spleeter's published MUSDB18 scores ([paper draft](https://www.github.com/deezer/spleeter/blob/master/paper.md)):
vocals 6.86, drums 6.71, bass 5.51, other 4.55 dB, against 8.78, 9.07, 8.37 and 5.01 dB measured
here for HT Demucs 6 (engine.md 11.4; not measured the same way). That is about 2 to 3 dB worse on
vocals, drums and bass, and a guitarist loses the guitar part.

**Training our own.** The datasets that allow commercial use are synthetic or narrow: Slakh2100
(CC BY 4.0, rendered from MIDI, [Zenodo](https://zenodo.org/record/4599666)), GuitarSet (CC BY 4.0)
and CocoChorales (CC BY 4.0). Every set of real band multitracks is non-commercial: MUSDB18,
MoisesDB (CC BY-NC-SA 4.0) and MedleyDB. The MoisesDB authors write that "by only using publicly
available data, it is not possible to train competitive source separation models"
([arXiv 2307.15913](https://arxiv.org/pdf/2307.15913)). The cost is the data, not the GPUs.

### C.3 Other pieces

Basic Pitch (Apache-2.0), Beat This! (MIT code and weights), Whisper (MIT) and the project's own
analysis code can all ship. FFmpeg is avoided on phones anyway (LGPL static linking on iOS is
unsettled, [trac 1229](https://trac.ffmpeg.org/ticket/1229)). madmom's models (CC BY-NC-SA), allin1
and BTC stay ruled out.
