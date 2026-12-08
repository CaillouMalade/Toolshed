# Toolshed on phones: Opus's take

*Written 2026-12-08 by Claude Opus 5.5, independently of the two other takes (Fable, Gemini).
Every number is marked **measured** (on this repository's Windows laptop, with the command),
**cited** (a source says so, with the link) or **estimated** (my arithmetic or judgement, with the
inputs named). No phone was available, so nothing here was measured on a phone.*

## In two minutes

**Can a phone do the separation? Yes, with HT Demucs 6.** It already runs on phones. On an
iPhone 17 Pro its network takes 0.35 s per 7.8-second window on the processor (cited), which
puts a 3-minute song at about 12 to 20 s. My estimate for a mid-range Android phone is 3 to 4
minutes on the processor (estimated from this laptop's measured speed). The exported network
is 115 MB, 58 MB in half precision, and fp16 loses nothing measurable once one overflow is
fixed (measured here). BS-RoFormer SW, the desktop default, is 29 times more work per song and has no licence at all, so it
stays on the desktop. Asking for fewer parts saves nothing with HT Demucs 6: it computes all six
in one pass.

**The licence is the real wall, not the phone.** No six-part separation model with guitar and
piano can be put in a public app with a clear licence today. HT Demucs 6 is "likely CC BY-NC" in
its author's words, BS-RoFormer SW has no licence, and everything trained on MUSDB18 or MoisesDB
is non-commercial. The only clean option I found with weights you can download is Deezer's
Spleeter (MIT, five parts: vocals, drums, bass, piano, other). It has **no guitar** and is about
2 dB worse. The other ways out are a paid SDK (AudioShake says it runs on phones; the price is
not published), or the team's own model trained on data with known rights.

**Links can't go in a store app.** Apple's guideline 5.2.3 and Google Play's intellectual
property policy both reject apps that download from YouTube and similar sites. On Android,
a sideloaded build can keep links (Seal on F-Droid does it with yt-dlp). On iPhone, files come
in through the Files app and the share sheet.

**Framework: keep Tauri 2 and the React UI, and move audio into Rust.** The mixer, the clock
and the phase vocoder (about 640 lines of TypeScript) get ported to Rust and play through the
phone's native audio. The reasons: a WebView on iOS is killed at about 2 GB, background audio
from WKWebView is unreliable, and the lock screen controls need native code anyway. The Python
engine becomes a Rust library: the ONNX network, plus Rust ports of the STFT, the chunking,
and the analysis (tempo, key, chords, sections, drums). Basic Pitch stays ONNX. Lyrics use the
phone's own speech recogniser on iOS and whisper.cpp on Android.

**My two recommendations**
- **Fully local, for Arthur:** a Tauri 2 app with a Rust audio and analysis core, running HT
  Demucs 6 on the phone. Android is sideloaded and keeps links. The iPhone build is installed
  from Xcode. Everything runs on the phone.
- **Distributable:** the same app without links. It is free and open source, with no ads,
  accounts or purchases. Spleeter 5-part ships as the built-in model with a clean licence.
  HT Demucs 6 is an optional download from Meta's own page, the user's choice, shown with its
  non-commercial note, exactly as the desktop app does now. A paid version waits for the team's
  own model or a licensed SDK.

## 1. Can six-part separation run on a phone?

### 1.1 What exists already (cited)

| evidence | what it shows | source |
|---|---|---|
| Logic Pro for iPad, Stem Splitter | Apple separates vocals, drums, bass, guitar, piano and other **on the device**, on iPads with an M1 or later | [Apple newsroom, May 2025](https://www.apple.com/newsroom/2025/05/logic-pro-amplifies-beat-making-on-mac-and-ipad-with-advanced-new-capabilities/), [Logic Pro for iPad guide](https://support.apple.com/guide/logicpro-ipad/lpip1b60ada3/ipados) |
| `htdemucs` Core ML export, iPhone 17 Pro | **0.35 s per 7.8 s window on the CPU**, 657 MB peak. The GPU gave wrong results (frequency branch) and the Neural Engine overflowed in float16. STFT and iSTFT are done outside the model | [t4t2k1m/metronitor-htdemucs-coreml](https://huggingface.co/t4t2k1m/metronitor-htdemucs-coreml) (measurement dated 2026-12-01; one anonymous source) |
| A Flutter app running htdemucs on phones | Android peak memory about 5 GB with ONNX Runtime's defaults, about 2.2 GB with the memory arena and graph optimisation off. iOS killed the app at that size until the increased-memory-limit entitlement was added. An iSTFT exported inside the graph as a dense DFT cost 1.75 s per window; done outside, it was cheap. Core ML compiles for about 20 s the first time on an iPhone | [newagedevs, Sept 2026](https://newagedevs.com/blog/music-separation-on-a-phone) |
| A DJ app's Core ML path, on a Mac | Spleeter on the Neural Engine: 4.2 s for a 6-minute track (85x real time) | [opendj PR #1186](https://github.com/openwave-studio/opendj/pull/1186) |
| A Mac set-builder | "The Neural Engine's compiler rejects HTDemucs"; it runs on the GPU in FP16 | [nikolaus018/passable](https://github.com/nikolaus018/passable) |

What this means: HT Demucs 6 fits a phone. Its weak spot is not the network but the plumbing
around it: STFT and iSTFT must be done by the app, the Neural Engine is not a given (float16
overflow), and memory has to be watched.

### 1.2 Measured here: HT Demucs 6 exported for a phone runtime

`docs/mobile/proofs/htdemucs_onnx.py` (results in `htdemucs_onnx.result.json` next to it) loads
the engine's own `htdemucs_6s` and cuts it the same way the phone ports above do. The app keeps
the STFT and iSTFT, and the runtime gets only the network. It exports that to ONNX (opset 17)
and checks it against PyTorch. Then it makes fp16 and int8 copies and times one window with ONNX
Runtime on this laptop's processor (Ryzen 9 8945HS).

All **measured** on this laptop, 2026-12-08. The Fable child was running its own proofs on
the same processor part of the time, so the timings may be a little slow.

| what | result | file |
|---|---|---|
| parameters | 27.4 M | `htdemucs_onnx.result.json` |
| work per 7.8 s window | 178 GFLOP (matrix products and convolutions) | same |
| windows in a 3-minute song (25 % overlap, as the engine) | 31, so about 5.5 TFLOP per song | same |
| exported network matches PyTorch | the network outside PyTorch gives the same stems to 88 dB (ONNX vs PyTorch); the cut itself is exact (243 dB) | same |
| file size, fp32 / fp16 / int8 | **114.6 / 57.8 / 40.5 MB** | same |
| published weights | already exact fp16 values: rounding them to fp16 changes nothing (243 dB), so a **58 MB download loses nothing** | `htdemucs_fp16.result.json`, A |
| plain fp16 arithmetic | **NaN**. Traced to one spot: the element count of a standard deviation (2,752,512) is computed in the graph and cast to fp16, whose maximum is 65,504 | B, and the hunt described in the script |
| fp16 arithmetic, the count made a constant, statistics kept in fp32 | **works: stems 54.8 dB from fp32** (error energy 1/300,000 of the signal) | C |
| int8, dynamic quantisation of the weights | **unusable: stems 2.6 dB from fp32**, and 4 to 5x slower on this CPU | `htdemucs_onnx.result.json` |
| time per window, ONNX Runtime CPU fp32, 1 / 4 / 8 threads | 5.47 / 2.20 / 1.61 s, so **170 / 68 / 50 s per song** | same |
| for comparison, the engine's PyTorch on the CPU | 63 s per 3-minute song (PROJECT_LOG, v0.4.0) | |
| peak memory, ONNX Runtime fp32, default / arena and graph optimisation off | **4.8 GB / 2.0 GB** (fp16-mixed: 6.0 / 2.3 GB) | `ort_memory.result.jsonl` |

What the proof settles:
- The export is straightforward once the STFT stays outside. The ops are all ordinary (Conv,
  ConvTranspose, MatMul, LayerNorm, InstanceNorm, Softmax, Erf), which every mobile runtime has.
- fp16 is a download win for free, and an arithmetic win after a two-line fix. That fix
  probably also explains the published Neural Engine failure ("float16 overflow"), but only a
  device can confirm that.
- Dynamic int8 is out. Static int8 with calibration might do better, but I would not spend
  time there before fp16 on a phone GPU or NPU has been measured.
- Memory is the thing to watch on Android: 2 GB with the lean settings.

### 1.3 Estimated: a 3-minute song on two phones

These are **estimates** built from the measurements above and cited benchmarks. None of them is
a phone measurement.

| phone | path | estimate | how |
|---|---|---|---|
| iPhone 17 Pro (A19 Pro) | Core ML, CPU only | **about 12 to 20 s** | cited: 0.35 s per window ([metronitor](https://huggingface.co/t4t2k1m/metronitor-htdemucs-coreml)) x 31 windows = 11 s, plus STFT, iSTFT and decode. Core ML uses Apple's matrix units, which ONNX Runtime's CPU kernels don't |
| iPhone 17 Pro | ONNX Runtime, CPU | **about 1 min** | measured 1.61 s per window here x (Geekbench 6 multi-core 12,900 for the laptop / 9,700 for the A19 Pro) = 2.1 s x 31. Sources: [Notebookcheck](https://www.notebookcheck.net/AMD-Ryzen-9-8945HS-makes-Geekbench-debut-alongside-new-Asus-ROG-Zephyrus-G14-variant.787734.0.html), [Tom's Guide](https://www.tomsguide.com/phones/iphones/iphone-17-pro-benchmarks-a19-pro) |
| iPhone 15 / 16 class | Core ML, CPU | about 20 to 40 s | the above, scaled by Geekbench (judgement) |
| mid-range Android (Galaxy A56, Exynos 1580) | ONNX Runtime, CPU fp32 | **about 3 to 4 min** | 1.61 s x (12,900 / 3,850) = 5.4 s per window x 31 = 2.8 min, plus throttling. Geekbench: [SamMobile](https://sammobile.com/news/test-reveals-galaxy-a56-exynos-1580-performance-boost) |
| same | GPU (LiteRT or ExecuTorch Vulkan), fp16 | maybe 1 to 2 min | the cited Flutter port saw 2.5x on an iPhone GPU over its CPU path ([newagedevs](https://newagedevs.com/blog/music-separation-on-a-phone)); unverified on Android |

Memory: 657 MB on the iPhone with Core ML on the CPU (cited), and about 2 GB with ONNX Runtime
(measured here, lean settings). App size: the app itself plus 58 MB for the model,
downloaded on first use or bundled.

So a recent iPhone separates a song in about the time it takes to read the track's name. A
mid-range Android phone needs a few minutes, which works if the progress is honest and the
separation keeps going while the user does something else (section 1.6).

**Fewer parts doesn't make it faster.** HT Demucs 6 computes all six outputs in one pass, so a
"4-part MVP" would cost the same time as six parts. Fewer parts only saves time with a
different, smaller network, for example Spleeter 2-stem or 4-stem.

### 1.4 BS-RoFormer SW on a phone

`docs/mobile/proofs/roformer_cost.py` builds the engine's `bs_roformer_sw` with its real
checkpoint and counts the work (**measured**):

| | HT Demucs 6 | BS-RoFormer SW |
|---|---|---|
| parameters | 27.4 M | 174.7 M |
| work per second of music | 23 GFLOP | 455 GFLOP |
| work per 3-minute song (with each model's overlap) | 5.5 TFLOP | **158 TFLOP (29x)** |
| CPU time per song on this laptop | 50 s (ONNX Runtime, 8 threads) | 1,575 s (PyTorch fp32, 8 threads); the engine docs give 777 s with PyTorch's default thread count |
| weights | 55 MB | 699 MB (about 350 MB in fp16) |

At 29 times the work, the estimate is 5 to 10 minutes on an iPhone 17 Pro and more than an hour
on a mid-range Android, with the phone hot the whole time. Its licence rules it out of a public
app anyway (section 2). Verdict: BS-RoFormer quality on a phone means the power-user tunnel to a
desktop (section 7), not on-device separation. A smaller RoFormer the team trains itself (for
example the 4-stem `dim=384, depth=8` shape at lower width) is a research question, not a port.

### 1.5 Runtimes, per platform

| platform | first choice | why | fallback |
|---|---|---|---|
| iPhone | **Core ML, `cpuOnly`**, converted from the same ONNX/PyTorch core (the conversion needs a Mac: `coremltools` has no Windows build) | The cited export ran correctly on the CPU at 0.35 s per window, about 5x my estimate for ONNX Runtime's CPU kernels on the same phone. It ran incorrectly on the GPU and the Neural Engine | ONNX Runtime CPU (same file as Android, about 1 min per song); then Core ML on the GPU or Neural Engine once the fp16 fix of 1.2 is applied and its output checked |
| Android | **ONNX Runtime, CPU (XNNPACK)** | Works on every phone, same file as iOS. NNAPI was deprecated in Android 15 ([Android NNAPI migration guide](https://developer.android.com/ndk/guides/neuralnetworks/migration-guide)), and vendor NPUs (Qualcomm QNN, MediaTek) each need their own build and testing | LiteRT with its GPU delegate, or ExecuTorch with Vulkan, measured on a real phone first |

Quantisation: fp16 storage is free (measured above). fp16 arithmetic works after the fix, at
54.8 dB from fp32. Dynamic int8 doesn't work (2.6 dB). Whatever is used, the app should check
its output on the first run on each device class. A short generated
mix is separated, and the parts must add back up to the input, the same test the engine
already uses.

### 1.6 Heat, battery, background

- **Heat (estimated).** A phone holds full CPU speed for roughly the first minute and then
  throttles. A 20-second separation on a recent iPhone won't notice. A 2-minute one on a
  mid-range Android will slow down towards the end, maybe by 20 to 40 % (judgement, nothing
  measured). Battery: a few percent per song at most (judgement: one to three minutes of a
  heavily loaded CPU).
- **Leaving the app during a separation.** On iOS, `BGContinuedProcessingTask` (iOS 26) lets a
  task the user started keep running with a progress notice. Background GPU access through it
  seems to be iPad-only ([Apple forums](https://developer.apple.com/forums/thread/816774)), and
  one developer reports CPU and Neural Engine work running 4 to 5 times slower in the background
  ([Apple forums](https://developer.apple.com/forums/thread/807957)). That is a second reason to
  use the CPU. On Android, a `mediaProcessing` foreground service is allowed 6 hours per 24
  hours ([Android docs](https://developer.android.com/develop/background-work/services/fgs/timeout)),
  plenty.
- **Background playback** needs native audio: see section 4.

### 1.7 Storage

Desktop runs keep float32 WAV stems, about 485 MB for six 4-minute parts (cited from app.md
section 5). That is too much on a phone. Estimated per 3-minute song: 16-bit FLAC about 60 to
110 MB for six parts (silent parts compress to almost nothing), and Opus at 160 kbit/s about
22 MB. Plan: keep Opus or AAC in the library, decode to float32 in memory when a song opens, and
offer a lossless export. Memory while playing: six 3-minute parts at 48 kHz in float32 are 415 MB
(arithmetic). That is fine in native memory and close to the danger zone inside a WebView
(section 4).

## 2. Licences for a distributed app

The rule from engine.md 11.2 stays: a weight file is only as free as the least free thing
behind it, meaning its own licence, the weights it was tuned from, and its training data.

### 2.1 Separation

| model | parts | weights licence | can it ship in a free app? | in a paid app? |
|---|---|---|---|---|
| HT Demucs 6 (`htdemucs_6s`) | 6 incl. guitar, piano | none declared; author: "likely CC-NC-BY"; maintainer elsewhere: "provided only for scientific purposes" ([audioshake summary](https://audioshake.ai/post/can-demucs-be-used-commercially-musdb18-model-weights-licensing)) | **not bundled.** A user-initiated download from Meta's own page, as on desktop, is the least risky route, but it is still a grey area | no |
| BS-RoFormer SW | 6 | none ("license: unknown"), data undisclosed, a re-upload | no | no |
| Anything trained on MUSDB18 / MoisesDB (SCNet XL, most RoFormers, UMX-HQ, umxl) | 4 | MUSDB18 is "academic purposes"; MoisesDB is CC BY-NC-SA 4.0 ([MoisesDB README](https://github.com/moises-ai/moises-db)); umxl is CC BY-NC-SA ([open-unmix](https://github.com/sigsep/open-unmix-pytorch)) | no | no |
| **Spleeter** 2/4/5 stems (Deezer) | 5: vocals, drums, bass, piano, other | "source code and pre-trained models ... distributed under a MIT license" ([JOSS paper](https://joss.theoj.org/papers/10.21105/joss.02154.pdf)). Trained on Deezer's own catalogue. The README itself only says "The code of Spleeter is MIT-licensed", and [issue #898](https://github.com/deezer/spleeter/issues/898) asking about the weights has had no maintainer answer since 2024 | **yes** | probably; ask Deezer to confirm in writing first |
| SAM Audio (Meta, Dec 2025) | prompted, any sound | custom "SAM License", which secondary sources read as allowing commercial use ([repo](https://github.com/facebookresearch/sam-audio)) | possibly, but far too big for a phone (small/base/large, gated) | read the licence text first |
| AudioShake SDK | 4+ | commercial licence, on-device on iOS and Android, encrypted model ([developer docs](https://developer.audioshake.ai/sdk/overview)) | with a contract | with a contract; price not published |
| LALAL.AI local SDK | stems | commercial, custom price; targets computers, servers and boards, phones not listed ([page](https://www.lalal.ai/local-processing-sdk/)) | n/a | n/a |
| The team's own model | any | whatever the training data allows | yes, if the data is clean | yes, if the data is clean |

Spleeter's published MUSDB18 SDR (cited from the [paper draft](https://www.github.com/deezer/spleeter/blob/master/paper.md),
MWF variant): vocals 6.86, drums 6.71, bass 5.51, other 4.55 dB. This repository measured
HT Demucs 6 at 8.78, 9.07, 8.37 and 5.01 dB on its 50 clips (engine.md 11.4). The two sets were
measured in different ways, so they can't be compared exactly, but the gap is roughly 2 to
3 dB on vocals, drums and bass. A guitarist loses the guitar part entirely: it stays in "other".

**What training our own would take (estimated).** The architecture is not the problem: SCNet
and BS-RoFormer are MIT code that is already vendored. The data is the problem. Clean sources
are Slakh2100 (2,100 tracks rendered from MIDI, CC BY 4.0 on its [Zenodo record](https://zenodo.org/record/4599666)), new renders of MIDI through sample
libraries whose licences allow it, GuitarSet-style recordings under CC BY, and multitracks
bought or commissioned with training rights. Synthetic-only training is known to transfer
poorly to real recordings, so a few hundred real licensed multitracks are the expensive part.
Compute is the cheap part: an HT Demucs-sized model trains in days on one rented A100/H100
class GPU, so hundreds to a few thousand euros (judgement). The data is weeks to months of work
plus money. This is the research track the repository already plans
([research/README.md](../../../research/README.md)).

### 2.2 The other models

| use | model | licence | ships? |
|---|---|---|---|
| tab notes | Basic Pitch (`nmp`) | Apache-2.0, code and weights; Spotify publishes ONNX, Core ML and TFLite files ([repo](https://github.com/spotify/basic-pitch)) | yes, with the NOTICE |
| lyrics, iPhone | Apple SpeechAnalyzer (iOS 26) | part of the OS, model managed by the system, 0 MB in the app ([addpipe](https://blog.addpipe.com/apple-speechanalyzer-api/)) | yes |
| lyrics, Android | Whisper small/base through whisper.cpp | weights MIT (OpenAI), whisper.cpp MIT | yes; 140 to 480 MB download |
| synced lyrics | lrclib.net | a free community API. The lyrics are someone else's copyright: showing them in a store app is a 5.2.1 / Play IP risk of its own. Keep it, but behind a setting and with the source shown | judgement call |
| beats and tempo | librosa's algorithm ported to Rust (ISC), or Beat This! ("The code and the published model weights are released under the MIT license" ([repo](https://github.com/CPJKU/beat_this)); some training files are copyrighted, which the authors mention) | Beat This! is fine, but **madmom's models are CC BY-NC-SA**, so don't pull madmom in | yes |
| chords, key, time signature, sections, drum sheet | the project's own code, no weights | MIT | yes |

### 2.3 FFmpeg on a phone

Don't ship it. The LGPL asks that a user can relink the app with another FFmpeg. On iOS,
where everything ends up statically linked and signed, that means shipping object files, and
FFmpeg's own maintainers would not call that settled
([trac #1229](https://trac.ffmpeg.org/ticket/1229)). Phones already decode everything Toolshed
needs: AVFoundation (`AVAssetReader`) on iOS, and `MediaExtractor` plus `MediaCodec` on
Android. Both read the audio track out of MP4 and MOV videos too. Symphonia (pure Rust,
MPL-2.0, file-level copyleft only) is the shared fallback. Encoding an export to WAV is plain
code. AAC or Opus export goes through the same OS APIs.

## 3. Store rules

| topic | Apple App Store | Google Play | outside the stores |
|---|---|---|---|
| links / yt-dlp | 5.2.3: no saving or downloading media from third-party sources without their authorisation ([guidelines](https://developer.apple.com/app-store/review/guidelines/), [rejection threads](https://developer.apple.com/forums/thread/765340)). **Rejected.** | IP policy (no downloading copyrighted works without authorisation) and the YouTube terms ([Play IP policy](https://support.google.com/googleplay/android-developer/answer/9888072)). **Rejected.** | Android: works. Seal (GPL, on F-Droid) bundles yt-dlp with Python through youtubedl-android ([F-Droid](https://f-droid.org/en/packages/com.junkfood.seal/index.html)). iOS: no realistic route |
| search by artist (Deezer) | fine as metadata, useless without a download | same | keep it in the Android sideload build |
| downloading model weights | allowed: Core ML even has an API to compile a downloaded model ([`compileModel(at:)`](https://developer.apple.com/documentation/coreml/mlmodel/compilemodel(at:))). 2.5.2 is about code that changes features, not data | allowed | n/a |
| Python inside the app | not workable (2.5.2, size, no subprocesses) | technically possible, but pointless for a store app | Seal shows it works on Android |
| songs from Apple Music / Spotify | DRM-protected, not readable. Say so in the app | same | same |

**Sideloading in 2026.** Android: Google's developer verification began on 2026-09-30 in Brazil,
Indonesia, Singapore and Thailand, with a worldwide rollout planned for 2027
([F-Droid open letter](https://f-droid.org/2026/02/24/open-letter-opposing-developer-verification.html),
[Keep Android Open](https://en.wikipedia.org/wiki/Keep_Android_Open)). A sideloaded APK will
soon need a verified developer behind it. Installing your own build with `adb` from your own
computer is the case Google said stays open, but check that before relying on it. F-Droid's
own builds are in conflict with the scheme. iPhone: a free Apple ID can install your own
build from Xcode for 7 days. The paid programme ($99 a year) makes that a year and opens
TestFlight. In the EU, alternative marketplaces like AltStore PAL exist, but each app still
needs Apple's notarisation, and the marketplace sets its own content rules
([Apple](https://developer.apple.com/support/alternative-app-marketplace-in-the-eu)).

## 4. Framework

### 4.1 What the phone does to the current audio design

The desktop app decodes all six parts into Web Audio `AudioBuffer`s, starts them on one clock,
and runs the phase vocoder in an `AudioWorklet` (app.md sections 5, 6, 32). On a phone:

- **Memory.** WKWebView's content process was killed at 2,048 MB on an iPhone 17 Pro, and the
  increased-memory entitlement does not apply to it
  ([Apple forums](https://developer.apple.com/forums/thread/834805)). The desktop app measured a
  568 MB JS heap for six 4-minute parts (app.md section 5). That fits under the limit, but
  with little room on older iPhones, and the waveform and loop copies come on top.
- **Background and interruptions.** WebKit's bug tracker and Apple's forums report that Web
  Audio is suspended in the background, and that an `AudioContext` stays silent after a phone
  call while reporting "running" ([WebKit 237878](https://bugs.webkit.org/show_bug.cgi?id=237878),
  [forum](https://developer.apple.com/forums/thread/121822)). A practice app that goes quiet when
  the screen locks is broken.
- **CPU.** The phase vocoder costs 47 to 58 ms per second of audio on the laptop (measured,
  app.md sections 32 and 40). A mid-range phone core is about half as fast single-threaded
  (Geekbench 6 single core: Exynos 1580 about 1,350 against 8945HS about 2,600; cited from
  [SamMobile](https://sammobile.com/news/test-reveals-galaxy-a56-exynos-1580-performance-boost)
  and [Notebookcheck](https://www.notebookcheck.net/AMD-Ryzen-9-8945HS-makes-Geekbench-debut-alongside-new-Asus-ROG-Zephyrus-G14-variant.787734.0.html)),
  so roughly 10 to 12 % of a core (estimated). It would run in a WebView, but with garbage
  collection and a busy UI thread nearby, which is where dropouts come from.
- **Lock screen controls, audio session, Bluetooth latency:** native APIs in every case.

**Decision: the audio engine moves to Rust.** The six parts live in native memory, and the mixer,
the gains, the loop, the count-in and the phase vocoder run in Rust. Playback goes through `cpal`
(CoreAudio on iOS, AAudio on Android) or a thin Swift/Kotlin shell. The WebView only sends
commands ("play at t", "gain 3 = 0.5", "speed 0.75") and reads the playhead. The phase vocoder,
the resampler (already Rust: `toolshed-pcm`), the limiter and the export are pure functions
with tests and golden outputs. They port one to one, and the existing TypeScript tests become
the specification. Bonus: the desktop app can use the same Rust engine later.

### 4.2 Which UI framework

| option | reuse | phone fit | effort for one developer | verdict |
|---|---|---|---|---|
| **Tauri 2 mobile + the current React UI, Rust audio** | the React components, state, contract types, design system and tests; `toolshed-pcm` | good once audio is native; Tauri 2 mobile is stable but younger than its desktop side; share-target, background task and media-session need small native plugins (existing ones: `tauri-plugin-native-audio`, `tauri-plugin-media-session` on [docs.rs](https://docs.rs/crate/tauri-plugin-media-session/0.2.3)) | lowest | **recommended** |
| Native Swift + Kotlin | Rust core through FFI only | best | two UIs, highest | later, if Tauri hits a wall |
| Flutter | the Rust core through `flutter_rust_bridge` | very good for touch | the whole UI rewritten in Dart | no: throws away the UI and the design system |
| React Native | React knowledge, not the DOM components | good | UI largely rewritten | no |

The UI still needs real phone work: one column, a mixer as vertical strips or a list with big
touch targets, the player bar at the bottom, a long press for solo, and the Play along view as
its own screen. That is layout and CSS work on the same components, not a rewrite.

## 5. The engine on a phone

Python doesn't ship. The contract stays: `result.json`, `chords.json`, `tab-*.json` and the rest
keep their schemas, so the UI code that reads them does not change. Only the transport changes,
from a CLI process to an in-process Rust library called through Tauri commands with the same
progress events.

| piece | today (Python) | on the phone | order |
|---|---|---|---|
| decode | FFmpeg | AVFoundation / MediaCodec, Symphonia fallback | 1 |
| resample | soxr | `toolshed-pcm` (already Rust) | 1 |
| separation | PyTorch | ONNX network + Rust STFT/iSTFT (`realfft`), Rust overlap-add (port of `chunking.py`), normalisation | 1 |
| loudness, presence | pyloudnorm, numpy | `ebur128` crate (MIT), a port | 2 |
| tempo, beats, metronome | librosa | a port of the onset envelope and dynamic-programming beat tracker; Beat This! ONNX later if better | 2 |
| key, chords, power chords, time signature, sections | the project's own numpy | ports (chroma from the same STFT) | 2 to 3 |
| drum sheet | the project's own NMF | port | 3 |
| tab notes | Basic Pitch ONNX + vendored post-processing | the same ONNX file + a port of the post-processing and the fretting DP | 3 |
| lyrics words | faster-whisper | SpeechAnalyzer (iOS), whisper.cpp (Android) | 3 |
| synced lyrics, word times | lrclib.net + own code | same HTTP call + port | 3 |
| links, search | yt-dlp, Deezer | Android sideload only (youtubedl-android), or not at all | 4 |

**How to keep the ports honest:** the Python engine stays the reference. For each piece, a
script runs it on the generated test signals that already exist (`synth.py`,
`playalong/testsignals.py`) and writes golden JSON. The Rust tests must match it within a
tolerance, the way `resample.golden.json` already works for the resampler.

## 6. Roadmap (one developer with AI help; effort is a judgement)

| phase | what | effort | done when |
|---|---|---|---|
| 0. Spike on real phones | Tauri 2 app on both phones: open a file, decode, run the ONNX network on a 30 s clip, play six parts in sync from Rust | 2 weeks | the numbers in section 1.3 are measured on a real iPhone and a mid-range Android, with memory and heat |
| 1. MVP | file in from Files or the share sheet, six parts on the device with a progress notice that survives leaving the app, mixer (mute, solo, volume), speed with pitch kept, A-B loop, library, background playback with lock screen controls | 6 to 8 weeks | a 3-minute song from tap to mixer on both phones; parts add up to the mix; no dropout in 10 minutes of locked-screen playback |
| 2. Practice parity | tempo, beats, metronome and count-in, key and transpose, chords, sections, waveforms, export through the share sheet | 4 to 6 weeks | the golden tests pass; the chords and sections match the desktop app on the same run |
| 3. Play along | tabs (Basic Pitch), lyrics (on-device speech + lrclib), drum sheet | 4 to 6 weeks | `playalong-check` style checks pass on the phone |
| 4. Distribution | the store build without links, Spleeter as the built-in model, the optional HT Demucs download with its note, privacy labels, licence screen, store listings | 2 to 3 weeks + review time | TestFlight and Play internal testing (needs Arthur's developer accounts) |
| parallel | the team's own clean-data model | months | it beats Spleeter on the repository's SDR clips |

**Only a real phone can verify:** separation time, memory peak and heat on each device class;
whether Core ML's GPU or Neural Engine path gives correct output for our export; ONNX Runtime
memory on Android; background separation on iOS (`BGContinuedProcessingTask`) and Android;
audio dropouts and latency with the Rust engine, wired and Bluetooth; the phase vocoder's CPU
cost on a phone core; the WebView's memory with the UI and waveforms; the share sheet and the
Files import; lock screen controls; how the phone behaves when a call interrupts playback.

## 7. Appendix: when the phone isn't enough

**Power users: a tunnel to their own desktop.** The desktop app could gain an optional "serve
to my phone" switch: a small HTTPS server that accepts a file and returns the parts, paired by a
QR code that holds a random key. It would work on the home Wi-Fi, or through a tunnel the user
starts only when needed (Cloudflare Tunnel, Tailscale Funnel), never an always-on VPN. This
brings BS-RoFormer quality to the phone for people who own a GPU. It needs an HTTP front end for
the engine, which today is a CLI.

**Accounts and a cloud store (short).** A GPU server could separate with any model in about
20 to 40 s per song (measured on the laptop's RTX 4050 for BS-RoFormer SW, engine v0.4). At
roughly $1 an hour of GPU, that is about a cent per song (estimated). The costs are not mainly
money:
- the model licences forbid exactly this (a hosted service is the clearest "commercial use");
- users upload copyrighted recordings to your server, so you need terms, takedown handling
  and storage rules;
- accounts, quotas, abuse limits and a privacy policy, plus GDPR.
Open questions for that separate thread: who pays, which model would be legal on a server
(only clean-data ones), and whether stems are kept or deleted after download.
