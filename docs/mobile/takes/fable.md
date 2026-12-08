# Toolshed on Android and iPhone: the fable take

Written 2026-12-08 against v0.4.0. One of three independent takes on the same brief.

## The two-minute version

**Six-part separation can run on a phone today.** HT Demucs 6 is small enough (27 million numbers,
52 MB at half precision) and I proved on this laptop that it leaves PyTorch cleanly: exported to ONNX
with the STFT moved into ordinary code, it gives the same stems as the original to 96 dB and runs a
3-minute song in about 65 to 80 seconds on four laptop CPU threads. Scaled by CPU benchmark scores, my
estimate is **20 to 60 seconds on a recent iPhone and 2 to 5 minutes on a mid-range Android phone**.
Those two figures are estimates; no phone was available. BS-RoFormer SW is out for Android and a
"maybe later" for top iPhones only.

**The real constraint is memory, not speed.** The same run peaked at 5.7 GB with ONNX Runtime's
default settings and 3.3 GB with its memory pool switched off. A published phone port hit the same
wall. This is the first thing to test on a real phone.

**No six-part model can legally ship in a public app.** The Demucs author says the weights "are
provided only for scientific purposes". BS-RoFormer SW has no licence. I found no model with guitar
and piano parts whose weights are cleared for redistribution. What is cleared is four parts only
(vocals, drums, bass, other), and even there the training data has a non-commercial history.

**My recommendations**

- **(a) Fully local, for Arthur's own phones:** keep the React interface in Tauri 2's mobile
  targets, replace the Python engine with a Rust one that runs ONNX models, and replace the Web Audio
  mixer with a native audio engine written once in Rust. Use HT Demucs 6, downloaded from its publisher
  on first use, exactly as the desktop does. Android first, because installing your own APK is free.
- **(b) Distributable:** the same app with three things removed or swapped. No link fetching (both
  stores forbid it). No lyrics text from lrclib (lyrics are copyrighted). A four-part model with an
  explicit licence instead of HT Demucs 6. A paid app should wait for a separator trained on data the
  project has rights to, which is a research project of months.
- **Before any of this:** two weeks of spikes on real phones. Three questions decide the plan:
  does separation fit in memory, does the interface run well in the phone's web view, and does a
  native six-part player stay in sync.

Rough total to feature parity: **four to six months** of the kind of agent-directed work that built
the desktop app. That is my estimate, with low confidence until the spikes are done.

## How to read the numbers

- **Measured** means I ran it on the development laptop today. Commands and full results are in
  [../proofs/fable/RESULTS.md](../proofs/fable/RESULTS.md). All proofs ran on the CPU only. Two other
  agents were using the machine, and repeat runs varied by up to 30 %.
- **Cited** means a source says so, with its URL. The web research was done by three research
  sub-agents; where they could only read a search snippet and not the page, I say "snippet".
- **Estimated** means my arithmetic on top of measured and cited numbers. I show the arithmetic.
- Nothing here was measured on a phone.

## 1. Can six-part separation run on a phone?

### What stops a PyTorch model from running on a phone

A phone cannot ship Python and PyTorch, so the model has to be converted into a file a phone runtime
can execute. The known obstacle for Demucs is its first and last step: it turns the audio into a
spectrogram with `torch.stft`, which produces complex numbers, and phone runtimes do not accept those
(cited: https://github.com/facebookresearch/demucs/issues/530).

The fix is to cut the model in three. Ordinary code computes the spectrogram, the converted model
does everything that was learned, and ordinary code turns the result back into audio.

### What I proved here

| Question | Result | Label |
|---|---|---|
| Does the cut work? | Yes. The ONNX file has 39 ordinary operator types and no complex numbers. Its stems match PyTorch's to 96.4 dB | measured, `p2_export_onnx.py` |
| How big is it? | 27.41 million parameters: 104.6 MB as fp32, 52.3 MB as fp16 | measured, `p1_htdemucs_cpu.py` |
| How fast on one laptop CPU thread? | 3.95 s per 7.8 s window in ONNX Runtime, twice real time. PyTorch needs 5.34 s | measured, `p3_onnx_runtime.py`, `p1` |
| A whole 3-minute song, four threads | 64.5 s (default settings) or 79.1 s (memory pool off) | measured, `p4_full_song_onnx.py` |
| Memory for that song | 5,678 MB default, 3,335 MB with the pool off. PyTorch: 1,660 MB | measured, `p4`, `p1 full` |
| Do 8-bit weights help? | On the transformer only: 61 MB file, 42 dB from the fp32 stems, same speed. On everything: output broken (13.7 dB) and six times slower | measured, `p3` |
| Is SCNet XL a phone candidate? | No. 222 s for 30 s of audio on four threads, about 15 times heavier than HT Demucs 6 | measured, `p5_other_models_cpu.py` |

Not measured: separation quality (SDR on music) of any converted or quantised file. The "dB from
fp32" figures compare outputs on generated audio and only show the conversion did not change the
arithmetic much.

### From laptop to phone: the estimate

The arithmetic: take the one-thread ONNX Runtime time (3.95 s per window, measured), scale it by the
ratio of Geekbench 6 single-core scores (cited below), multiply by 31 windows for a 3-minute song,
then divide by the gain I measured from using more threads on the laptop (1.5x for two threads, 2.1x
for four). Phones have fewer fast cores than the laptop, so I treat 2.1x as the optimistic end.

| Device | Geekbench 6 single / multi (cited) | One thread, 3-min song (estimated) | With 2 to 4 threads (estimated) |
|---|---|---|---|
| Ryzen 9 8945HS, the laptop | 2649 / 13342 | 122 s (measured, extrapolated from one window) | 59 to 82 s (measured) |
| iPhone 17 Pro, A19 Pro, 12 GB | 3834 / 9988 | 85 s | 40 to 57 s |
| iPhone 16, A18, 8 GB | 3301 / 8033 | 98 s | 47 to 65 s |
| Pixel 9a / 10a, Tensor G4, 8 GB | about 1730 / 4530 | 187 s | 90 to 125 s |
| Galaxy A56, Exynos 1580 | 1358 / 3867 | 239 s | 115 to 160 s |
| Snapdragon 7s Gen 3 phone | 1164 / 3252 | 279 s | 135 to 185 s |

Sources for the scores (phone scores are snippets of reviews, not Geekbench's own database):
https://www.tomsguide.com/phones/iphones/iphone-17-pro-benchmarks-a19-pro,
https://www.tomsguide.com/phones/google-pixel-phones/google-pixel-9a-performance-tested-heres-how-it-compares-to-the-best-cheap-phones,
https://www.gsmarena.com/google_pixel_10a-review-2943p4.php,
https://gadgets.beebom.com/guides/snapdragon-7s-gen-3-benchmark-specs,
https://www.notebookcheck.net/AMD-Ryzen-9-8945HS-Processor-Benchmarks-and-Specs.780993.0.html

A phone GPU should beat these CPU figures. What other people measured on real phones:

| Who measured what | Result | Source |
|---|---|---|
| HT Demucs 4-part, fp32, Galaxy S23 Ultra GPU (LiteRT) | 60 s clip in 20.9 s warm; peak memory 1.93 GiB. That is about 63 s for 3 minutes (my arithmetic) | https://huggingface.co/soniqo/HTDemucs-Android |
| HT Demucs 4-part, unnamed iPhone and Android | 12 s clip in 11 s on CPU after tuning; the iPhone GPU was 2.5x faster than its CPU | https://newagedevs.com/blog/music-separation-on-a-phone |
| Mel-Band RoFormer vocals (about 228 M parameters), iPhone 17 Pro GPU | 8 s chunk in 1.23 s warm | https://huggingface.co/mlboydaisuke/MelBandRoformer-Vocal-CoreAI |
| Open-Unmix, quantised, Pixel 6 | 4-minute file in 3 minutes | https://demixr.github.io |

I found no published phone timing for HT Demucs 6 itself, and none for any mid-range Android phone.

**My estimates for a 3-minute song with HT Demucs 6:**

- **Recent iPhone: 20 to 60 seconds.** The top of the range is CPU only; the bottom assumes the
  cited 2.5x GPU gain holds.
- **Mid-range Android: 2 to 5 minutes.** The table gives 1.5 to 3 minutes; I widen it because
  ONNX Runtime on Arm is less tuned than on x86, and a hot phone slows down. A GPU could bring this
  under 2 minutes, but the only GPU measurement is on a flagship.

### Memory, app size, heat

- **Memory is the risk.** My 5.7 GB and 3.3 GB figures match the phone report above, where the same
  runtime reached about 5 GB on Android and was killed, then 2.2 GB after tuning. iOS killed that app
  at about 2.2 GB until it added the increased-memory-limit entitlement (cited, same newagedevs URL).
  PyTorch's 1.66 GB and LiteRT's 1.93 GiB show 2 GB is reachable. On a phone the stems must also be
  written to disk window by window instead of held in memory, which removes 424 MB (measured share).
  A phone with 6 GB of RAM may not manage it at all. Unverified until tested.
- **App size (estimated):** the app itself 20 to 40 MB including the runtime. The separation model
  downloads on first use: 52 MB at fp16. Basic Pitch is 0.2 MB. Whisper small at 486 MB is too big
  for a phone default; see section 5.
- **Heat and battery (estimated):** at an assumed 5 W for 1 to 5 minutes, one song costs 0.1 to
  0.4 Wh, about 0.5 to 3 % of a 15 Wh battery. The only measured phone data is for language models:
  an iPhone 16 Pro lost about 40 % of its speed once warm (cited: https://arxiv.org/html/2603.23640).
  One song should finish before that; a queue of ten will not.
- **Background work:** Android allows a foreground service for media processing, capped at 6 hours a
  day (cited: https://developer.android.com/develop/background-work/services/fgs/timeout). iOS 26 has
  a continued-processing task for user-started jobs, but a developer reports the GPU is not available
  in the background on any iPhone tested (cited: https://developer.apple.com/forums/thread/816774).
  Plan for "keep the app open while it separates" on iPhone.

### The options, one line each

| Option | Verdict |
|---|---|
| ONNX Runtime, CPU | Proven here. Works on both platforms from Rust. The baseline. Needs memory tuning |
| Core ML on iPhone | The natural second step for speed. The cut model has only ordinary layers. Unverified |
| Core AI (new in iOS 27) | Cited as running a large RoFormer on the iPhone GPU. Too new to depend on (https://developer.apple.com/documentation/coreai) |
| LiteRT GPU on Android | The only published phone measurement uses it. The second step on Android |
| ExecuTorch | 1.0 since October 2025; ports of HT Demucs exist without published numbers (https://github.com/demixr/demucs-executorch) |
| Android NNAPI | Deprecated in Android 15. Do not use (https://developer.android.com/ndk/guides/neuralnetworks/migration-guide) |
| Phone NPUs | Nobody has published a separation measurement on one. Skip |
| int8 quantisation | Only on the transformer layers, and it saves download size, not time |
| fp16 | Halves the download. Let the phone runtime's own converter do it |
| Chunked processing | Already how it works: 7.8 s windows. The window cannot be made shorter for this model |
| Smaller or distilled models | None with six parts exists. The Demixr app dropped the six-part model for quality (https://github.com/demixr/demixr-app) |
| BS-RoFormer SW | CPU: 777 s for 2:57 on the laptop (README, measured), so 17 to 45 minutes on a phone (estimated from multi-core scores). On an iPhone 17 Pro GPU perhaps 30 to 60 s, judging by the cited RoFormer figure, but nobody has converted this model. Phase 4, iPhone only |

Apple Music Sing and djay's Neural Mix already separate in real time on iPhones from the A13 chip on,
with private models (cited: https://support.apple.com/en-gb/127940,
https://help.algoriddim.com/hc/en-us/articles/11640778952220). Moises on phones uses the cloud
(cited: https://help.moises.ai/hc/en-us/articles/9173509988124-Is-it-possible-to-use-Moises-offline).

## 2. Licences

A model has three separate licences: the code, the trained weights, and the data it was trained on.
An MIT licence on the code says nothing about the weights. This is a careful reading, not legal advice.

### Separation

| Model | Parts | Weights | Trained on | Can it ship in a public app? |
|---|---|---|---|---|
| HT Demucs 6 | 6 | Author: "The model weights are not covered by the MIT license, and are provided only for scientific purposes" | MUSDB18-HQ plus 800 songs | No. Personal use only |
| BS-RoFormer SW | 6 | No licence; one re-uploader lists CC BY-NC-SA | Undisclosed | No |
| SCNet | 4 | Author: "distributed under the MIT License"; converted copies may be redistributed | MUSDB18-HQ | The best explicit grant. The data question is open |
| Open-Unmix `umxhq` | 4 | MIT on Zenodo | MUSDB18-HQ | Same position as SCNet, lower quality (about 4 to 6 dB) |
| Open-Unmix `umxl` | 4 | CC BY-NC-SA 4.0 | Private | No |
| Spleeter | 2, 4 or 5 (piano, no guitar) | MIT according to its paper; the README only covers the code, and a question about the weights has gone unanswered since 2024 | Deezer's own catalogue | Probably. The cleanest data story, 2019 quality, cut at 11 or 16 kHz |
| Meta SAM Audio | by text prompt | Custom "SAM License", silent on commercial use | Not checked | Unclear, and far too large for a phone |

Sources: https://github.com/facebookresearch/demucs/issues/327,
https://huggingface.co/jarredou/BS-ROFO-SW-Fixed, https://huggingface.co/Ryan5453/unblend,
https://github.com/starrytong/SCNet/issues/35, https://zenodo.org/records/3370489,
https://github.com/sigsep/open-unmix-pytorch,
https://raw.githubusercontent.com/deezer/spleeter/master/paper.md,
https://github.com/deezer/spleeter/issues/898,
https://github.com/facebookresearch/sam-audio/blob/main/LICENSE

Three things follow.

1. **The Demucs statement is stricter than the repository records.** `THIRD_PARTY_NOTICES.md` says
   the author considers CC BY-NC likely. The research did not find that wording; it found "only for
   scientific purposes". The notice deserves a correction (I was not allowed to edit it).
2. **MUSDB18's terms are the weak point of every "MIT" four-part model.** The dataset says "the
   tracks can only be used for academic purposes" (https://sigsep.github.io/datasets/musdb.html). A
   model author can license their weights, but cannot grant rights over the data they did not have.
   Whether trained weights carry a dataset's restriction is unsettled. So SCNet and Open-Unmix are
   lower risk, not zero risk. Spleeter avoids this, at a real cost in sound.
3. **Guitar and piano as separate parts have no legal source today.** Two extended searches for a
   permissive six-part model from 2025 or 2026 found none. That is a failed search, not proof.

### Training our own

Datasets that allow commercial use: Slakh2100 (CC BY 4.0, but synthesised from MIDI), GuitarSet (CC BY
4.0, solo guitar), CocoChorales (CC BY 4.0, synthetic, no band instruments). Every dataset of real
band multitracks is non-commercial: MUSDB18, MoisesDB (CC BY-NC-SA), MedleyDB (CC BY-NC-SA).
Cambridge-MT is for "educational purposes". Sources: https://zenodo.org/records/4599666,
https://zenodo.org/records/3371780, https://magenta.withgoogle.com/datasets/cocochorales,
https://github.com/moises-ai/moises-db, https://zenodo.org/records/1649325.

The MoisesDB authors write that "by only using publicly available data, it is not possible to train
competitive source separation models" (https://arxiv.org/pdf/2307.15913). BS-RoFormer took about four
weeks on 16 A100 GPUs per part (https://arxiv.org/pdf/2309.02612). A Demucs-sized model needs far
less compute, but I could not verify a figure. So a clean six-part model needs licensed multitracks
or a large synthetic set, plus weeks of rented GPUs. My estimate: months, and a quality below HT
Demucs 6 at first. It fits the existing `research/` plan and should not block the phone app.

### Everything else

| Piece | Licence | Verdict |
|---|---|---|
| Basic Pitch (tabs) | Apache-2.0; the repository ships ONNX, Core ML and TFLite files | Ships (https://github.com/spotify/basic-pitch) |
| Chords, sections, drum sheet, key, tempo, time signature | The project's own code | Ships once rewritten without Python |
| Beat This! (beats and downbeats, 8.1 MB small model) | MIT, code and weights; authors note some training audio is copyrighted | A ready alternative to rewriting librosa's beat tracker (https://github.com/CPJKU/beat_this) |
| madmom models, Essentia models, allin1, BTC | Non-commercial or unstated | Still ruled out |
| Whisper weights, whisper.cpp, WhisperKit | MIT (WhisperKit verified at https://github.com/argmaxinc/WhisperKit; the other two from my own knowledge) | Ships |
| Apple's on-device speech API (iOS 26) | Part of the system | Free to call, nothing to download |
| lrclib lyrics | lrclib states no terms; lyrics belong to publishers | Fine for personal use. A copyright risk in a distributed app, more so a paid one (https://lrclib.net/docs.md, https://www.thefader.com/2019/06/26/who-owns-lyrics-explainer) |

### FFmpeg on a phone

FFmpeg is LGPL 2.1 or later, and its own checklist says to link dynamically
(https://www.ffmpeg.org/legal.html). On Android a separate `.so` file satisfies that. On iOS the
question has been argued since 2012 without a clear answer
(https://trac.ffmpeg.org/ticket/1229).

**Recommendation: do not ship FFmpeg on phones at all.** Both systems decode MP3, AAC, M4A, FLAC, WAV
and video soundtracks themselves, at no licence cost and no app size. Symphonia, a Rust decoder under
MPL-2.0, covers the same common formats in shared code (https://github.com/pdeljanov/Symphonia). The
price is losing rare formats.

For speed and pitch, the project's own phase vocoder has no licence question. If a library is ever
wanted: Signalsmith Stretch is MIT and Bungee is MPL-2.0; Rubber Band is GPL or paid; SoundTouch is
LGPL (https://github.com/Signalsmith-Audio/signalsmith-stretch, https://github.com/kupix/bungee,
https://www.breakfastquay.com/rubberband/).

## 3. App store rules

**Link fetching is forbidden on both stores.**

- Apple, guideline 5.2.3: apps must not "include the ability to save, convert, or download media from
  third-party sources (such as Apple Music, YouTube, SoundCloud, Vimeo, etc.) without explicit
  authorization from those sources" (https://developer.apple.com/app-store/review/guidelines/).
- Google Play forbids "Apps that access or use a service or API in a manner that violates its terms of
  service" (https://support.google.com/googleplay/android-developer/answer/9888379) and apps "that
  allow users to download a local copy of copyrighted content without authorization"
  (https://support.google.com/googleplay/android-developer/answer/9888072).
- Android apps that wrap yt-dlp, such as Seal and YTDLnis, publish on GitHub and F-Droid only
  (https://github.com/junkfood02/Seal, https://github.com/deniscerri/ytdlnis).

**Downloading model weights is allowed on both.** Apple documents downloading models at run time
(https://developer.apple.com/documentation/coreml/downloading-and-compiling-a-model-on-the-user-s-device).
Rule 2.5.2 forbids downloading code, and weights are data. Rule 4.2.3 requires the app to state the
size and ask first. Apple will host the files for apps targeting iOS 26
(https://developer.apple.com/help/app-store-connect/manage-asset-packs/overview-of-apple-hosted-asset-packs/).
Google Play hosts models up to 1.5 GB each (https://developer.android.com/google/play/on-device-ai).

**Ways around the stores**

| Route | Cost and limits | Source |
|---|---|---|
| Android APK from GitHub | Free today. From 2027 Google plans to require a verified developer for all installs on certified phones: a free account limited to 50 devices, or 25 USD with identity documents, or the user turns on an "advanced flow" with a one-day wait | https://developer.android.com/developer-verification/guides/faq |
| F-Droid | Free software only. An app that fetches non-free weights would probably carry a "NonFreeAssets" flag. No rule mentions model weights; ask the maintainers | https://f-droid.org/docs/Anti-Features/ |
| iPhone, free Apple account | Your own phone only: 3 apps, reinstall every 7 days | https://developer.apple.com/support/compare-memberships/ |
| iPhone, TestFlight | 99 USD a year, 10,000 testers, builds expire after 90 days, the first build is reviewed | https://developer.apple.com/testflight/ |
| iPhone, EU alternative marketplaces | Still needs the 99 USD programme and Apple's notarisation. Rule 5.2.3 appears not to be part of notarisation, but confirm on Apple's page before relying on it | https://developer.apple.com/support/dma-and-apps-in-the-eu/ |
| Google Play, new personal account | 25 USD, then a closed test with 12 testers for 14 days before release | https://support.google.com/googleplay/android-developer/answer/14151465 |

**How songs get in without links:** the file picker, the share sheet ("Open in Toolshed" from Files,
a browser download, a cloud drive or a messaging app), and plain file URLs. Moises does the same
(https://apps.apple.com/US/app/id1515796612). Subscription tracks from Apple Music or Spotify cannot
be read by any app.

## 4. Framework

### The three facts that decide it

1. **Tauri 2 on phones has no sidecar.** Its shell plugin on Android and iOS "only allows to open
   URLs" (https://v2.tauri.app/plugin/shell/). The Python engine cannot come along under any framework.
2. **Web Audio stops when an iPhone locks.** WebKit suspends the audio context of a backgrounded
   WKWebView (https://bugs.webkit.org/show_bug.cgi?id=237878,
   https://bugs.webkit.org/show_bug.cgi?id=261554). A practice app that goes silent when the screen
   locks is broken.
3. **The desktop mixer keeps every part fully decoded in memory** (`app/src/mixer/audioEngine.ts`).
   Six stereo parts of a 3-minute song at 48 kHz in 32-bit floats are 6 x 180 x 48,000 x 2 x 4 bytes =
   415 MB (calculated), before the original mix and loading copies. The web view's process on an iPhone
   is killed somewhere between 1.5 and 2 GB and the limit cannot be raised
   (https://developer.apple.com/forums/thread/823061). A 6-minute song would not be safe.

So on a phone the mixer and the phase vocoder leave the web view, whatever draws the screen.

### Recommendation: Tauri 2 mobile, with the audio and the engine in Rust

| Option | What is reused | What is rewritten | Verdict |
|---|---|---|---|
| **Tauri 2 mobile + Rust core** | The React interface, its state logic and most of its 625 tests, the design, the Rust shell, `toolshed-pcm` | The mixer (as native audio), the layout for small screens, two thin Swift and Kotlin plugins | **Recommended** |
| Swift and Kotlin, fully native | The Rust core only | The whole interface, twice | The best result, twice the interface work. The fallback |
| React Native | Some TypeScript logic | Every screen (no DOM, no canvas, no CSS) and the audio | A rewrite without native's benefit |
| Flutter | The Rust core only | Everything, in a new language | No |

The principle: **put everything valuable in one Rust library with no interface**, and let the screen
be replaceable. If Tauri's web view proves too slow on a mid-range phone, the same library sits under
a native interface and nothing is lost. Tauri's mobile plugins are written in Swift and Kotlin and
can call Rust even while the web view is suspended
(https://v2.tauri.app/develop/plugins/develop-mobile/).

### What the native audio engine does

- Reads the six parts from disk in small blocks instead of decoding them whole, so memory stays at a
  few megabytes.
- Mixes them in one audio callback. One callback is what keeps the parts in sync; Android's Oboe
  documentation recommends exactly this
  (https://android.googlesource.com/platform/external/oboe/+/HEAD/docs/FAQ.md). Separate players
  drift by 10 to 15 ms.
- Runs the project's own phase vocoder, ported from TypeScript to Rust, for speed and pitch. Apple's
  built-in time stretcher has quality complaints (https://developer.apple.com/forums/thread/769240)
  and Android has none of that quality built in.
- Sends the playhead position to the interface a few dozen times a second.
- Owns background playback and the lock-screen controls through the two plugins: an audio session
  with the "audio" background mode on iOS, a media-playback foreground service on Android.

The web view keeps what it is good at: layout, the chord strip, lyrics, tab and drum canvases, the
waveforms (drawn from precomputed peaks, as now).

### Phone adaptations

| Topic | Plan |
|---|---|
| Touch and small screens | One column: player bar pinned at the bottom, mixer rows as large touch targets, Play along as a full-screen tab. The app already passes a 320-pixel-wide check on desktop (`narrow-check.mjs`), which is a start, not a phone layout. Keyboard shortcuts become gestures: tap a chip to mute, long-press to solo |
| Storage | Desktop stores 32-bit float WAV, about 500 MB for a 4-minute song (README, measured). On a phone, store parts compressed. Estimated: 16-bit FLAC about 140 MB per 4-minute song, AAC or Opus at 192 kbit/s about 35 MB. Default to lossy with a lossless setting, and show library size with a delete button |
| Files and links | File picker and share sheet in every build. Links only in a personal build, and only later (section 5) |
| Battery and heat | One separation at a time, a visible progress screen, and a pause if the system reports it is hot |
| Interruptions | Phone calls, headphones unplugged, another app taking the audio: the native engine must pause and resume correctly. Device-only testing |

## 5. The engine without Python

The contract in `engine/CONTRACT.md` stays. The Rust engine writes the same `result.json` and
`playalong/*.json`, so the interface does not change, and the Python engine becomes the reference:
run both on the same generated audio and compare the files. The engine is about 5,400 lines of
Python outside the vendored networks (counted with `wc -l`).

| Order | Piece | On the phone | Effort (estimated) |
|---|---|---|---|
| 1 | Decode to 44.1 kHz floats | System decoders or Symphonia, then the existing `toolshed-pcm` resampler | Small |
| 2 | Separation | The ONNX file from proof 2, ONNX Runtime through its Rust bindings, STFT and overlap-add in Rust, stems streamed to disk | Medium, and the memory tuning is the unknown |
| 3 | Loudness and part activity | Plain arithmetic in Rust | Small |
| 4 | Tempo, beats, key, time signature | Rewrite the librosa steps the engine uses (spectrogram, onset strength, beat tracking, chroma, the median filter). Or use Beat This! as an ONNX model for beats | Large. The biggest rewrite |
| 5 | Chords | The engine's own templates on top of the chroma from step 4 | Small after step 4 |
| 6 | Tabs | Basic Pitch stays an ONNX model; its note post-processing and the fretting logic move to Rust | Medium |
| 7 | Drum sheet | The engine's own factorisation, in Rust | Medium |
| 8 | Sections, lyric alignment | Own rules and onset detection, in Rust | Small to medium |
| 9 | Lyrics transcription | whisper.cpp with a smaller model than desktop's 486 MB, or Apple's built-in speech API on iPhone. Word accuracy on sung vocals with a smaller model is unmeasured | Medium |
| 10 | Fixing a part (`rework`) | Needs a second model on the phone. Last | Medium |
| No | yt-dlp, Deno, song search | Not on phones. Android can embed yt-dlp with a bundled Python, as Seal does, for a personal build only. On iPhone it is not practical | Skip or late |

Steps 3 to 8 also benefit the desktop: once they exist in Rust, the desktop could drop most of its
1.4 to 5.1 GB Python install. That is a later decision, not part of this plan.

## 6. The two versions

### (a) Fully local, for Arthur

- Android first, installed as an APK. iPhone second: it needs the Mac and Xcode, and either a
  reinstall every 7 days or the 99 USD programme. That purchase is Arthur's call.
- HT Demucs 6 at fp16, downloaded from its publisher on first use with the same notice as the
  desktop. Six parts, all computed in one pass, so "fewer parts first" saves nothing with this model.
- Songs come in as files and through the share sheet. The practical route for a YouTube song is
  still the desktop app, then moving the file to the phone.
- lrclib lyrics stay, as on desktop.
- Later, on a 12 GB iPhone only: BS-RoFormer SW on the GPU, if it converts.

### (b) Distributable

The same code with a build switch that changes three things.

1. **No link fetching and no song search.**
2. **A separation model with an explicit grant.** Four parts. SCNet in its base size is the
   candidate (MIT from its author, and a phone port exists:
   https://github.com/demixr/scnet-executorch). I measured only the XL size, which is too heavy; the
   base size is unmeasured. Open-Unmix `umxhq` is the fallback and Spleeter the most conservative
   choice.
3. **No lyrics text from lrclib.** Offer on-device transcription, or no lyrics.

Then, by how it is distributed:

| Build | Model | Comment |
|---|---|---|
| Free, open source, APK on GitHub | Could keep offering HT Demucs 6 as a download from its publisher, as the desktop does today | The same accepted risk as the desktop. The author's "scientific purposes" wording makes it weaker than the notices assume |
| Free, on the stores | Four-part model only | Distribution through a store, with a developer account in Arthur's name, is where I would stop relying on unclear weights |
| Paid | Own model, or Spleeter | Wait for the project's own separator. The MUSDB18 history of SCNet and Open-Unmix is hardest to defend when money is taken |

A tunnel to a home machine stays possible for power users, because the contract already separates
the interface from the engine. It needs no design work now.

## 7. Roadmap

Effort is in weeks of agent-directed work at the pace of the desktop project, and is estimated.

| Phase | What | Effort | Done when |
|---|---|---|---|
| 0. Spikes on real phones | (1) Tauri mobile shell showing the existing interface on one Android phone and one iPhone. (2) One song through the ONNX file with ONNX Runtime: time, peak memory, heat. (3) A bare native player mixing six files in sync with the screen locked | 1 to 2 | The three open questions have measured answers. Any of them can change this plan |
| 1. MVP | Open a file or receive a share, separate with HT Demucs 6, library, mixer with mute, solo and volume, speed with pitch kept, background audio and lock-screen controls. Android first | 5 to 7 | A song can be practised end to end on the phone with no network |
| 2. Practice | A-B loops, transpose, metronome, tempo, key and beats (engine step 4), waveforms, export and share of a mix | 4 to 6 | Parity with the Practice card |
| 3. Play along | Chords, guitar and bass tabs, drum sheet, sections | 4 to 6 | Parity with Play along, except lyrics |
| 4. Lyrics and speed | lrclib and alignment, on-device transcription, GPU paths (Core ML, LiteRT), BS-RoFormer SW on top iPhones, fixing a part | 4 to 6 | Feature parity |
| 5. Distribution | The build switch, the four-part model measured and converted, store listings, Play's 12-tester closed test, TestFlight | 2 to 4, plus review time | Only when Arthur decides to publish |

Phases 1 to 4 add up to 17 to 25 weeks.

## 8. What needs a real phone

Nothing below can be settled on the laptop.

1. Separation time for a 3-minute song with HT Demucs 6: one recent iPhone, one mid-range Android
   with 8 GB, ideally one with 6 GB.
2. Peak memory during separation, and whether the system kills the app. On iPhone, with and without
   the increased-memory entitlement.
3. Heat and slowdown across three songs in a row, and battery percentage per song.
4. Whether separation survives the app going to the background, on both systems.
5. GPU paths: does the cut model convert to Core ML and LiteRT, is the output still right, and how
   much faster is it. One port reports its GPU returning a wrong segment about 2 % of the time
   (https://huggingface.co/arraypress/stems-demucs), so correctness needs checking, not only speed.
6. The React interface in WKWebView and Android WebView: frame rate while playing, the canvas tab and
   drum sheet, the hand-drawn textures, touch latency.
7. Six parts in sync from the native engine, with the screen locked, over Bluetooth, through a phone
   call and a headphone unplug.
8. The phase vocoder in Rust on a phone's audio thread: no dropouts at 0.5x on the mid-range Android.
9. The share sheet and file picker with real files from Files, a browser, WhatsApp and a cloud drive.
10. Storage: real sizes of compressed parts, and how the app behaves when the phone is nearly full.
11. The first-use model download on mobile data and on a dropped connection.
12. Whisper or the system speech API on sung vocals, for word accuracy.
13. Separation quality by ear on the phone's output against the desktop's, since quantised and fp16
    variants have no quality measurement.

## Appendix: accounts and a cloud store (short, by request)

A server could separate songs for phones too weak to do it, sync a library between devices, or hold
a shared cache of results.

- **Cost:** a GPU server costs money per song, which forces a paid plan or a quota.
- **Licences:** running the models as a service for others is commercial use of weights that are
  non-commercial, so the same model problem returns in a stronger form.
- **Copyright:** uploading users' songs to a server and storing the stems makes the project a host of
  copyrighted audio. A shared cache of separated songs is distribution.
- **Privacy:** "local audio files never leave your computer" stops being true. Accounts bring GDPR
  duties: consent, deletion, a privacy policy, a named data controller.
- **Open questions:** who pays, where the server is, whether sync could work through the user's own
  iCloud or Google Drive with no project server at all (the cheapest answer, and the one I would look
  at first), and whether any of it is worth doing before a clean model exists.
