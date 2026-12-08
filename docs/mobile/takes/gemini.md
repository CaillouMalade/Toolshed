# Bringing Toolshed to iOS and Android: Architecture, Feasibility, Licensing, and Roadmap

Date: 2026-12-08
Scope: Planning and proof-of-concept evaluation based on Toolshed v0.4.0 (`mobile-plan` branch), desktop proof measurements on Windows (Ryzen 9 8945HS, NVIDIA GeForce RTX 4050 Laptop 6 GB), and platform documentation current as of December 2026.

Note on desktop measurements: All timing and memory benchmarks reported as measured in this document were captured on a shared Windows 11 test machine where concurrent agents may have used the GPU and CPU at the same time, so individual latency numbers may include contention effects. Throughout this report, every quantitative claim is labeled as **measured** (with its command and proof JSON), **estimated** (with the underlying arithmetic or hardware basis), or **cited** (with a canonical source URL).

---

## 1. Two-Minute Summary

Six-part audio separation can run on a phone today without a server, and desktop Toolshed's React interface can carry over directly to iOS and Android, **but the engine and audio stack cannot simply be compiled as-is, and the desktop weights cannot ship in a public or paid store app**.

Four findings drive the entire plan:

1. **Audio playback must leave the browser view before mobile work starts.** Desktop Toolshed already spends 55 ms per second running the JavaScript phase vocoder in WebView2 (measured in v0.4.0 benchmarks) and holds 395.5 MiB of uncompressed float32 buffers in RAM for six 3-minute stems at 48 kHz, or 461.4 MiB when keeping the original mix (`proof3_mobile_storage.py`, analytical model). On mobile, background WebView timers suspend, Bluetooth and phone call route changes drop audio, lock-screen controls are missing, and 395 MiB triggers iOS Jetsam kills on 4 GB and 6 GB iPhones. Moving mixing, seeking, looping, and the phase vocoder into a shared Rust crate (`toolshed-audio` atop `toolshed-pcm`) that drives `AVAudioEngine` on iOS and `Oboe` on Android while streaming 2-second ring buffers cuts playback RAM from 395.5 MiB to 4.39 MiB (a 90x reduction, `proof3_mobile_storage.py`).
2. **Keep Tauri 2 Mobile and the React 19 UI.** Tauri 2 shares desktop UI, Canvas tab and drum sheet renderers, theme styling, narrow responsive breakpoints (320 px and 720 px), and 634 existing frontend tests. Replacing only the shell audio bridge and desktop-only mouse gestures (such as double-clicking a volume bar in `Mixer.tsx`) takes far less effort than maintaining two native UI codebases in SwiftUI and Jetpack Compose.
3. **Only HTDemucs 6 fits on phones today, and FP16 ONNX had a hidden trap that we solved.** In `proof1_model_profile.py`, a 3-minute song needs 5.53 TFLOPs (measured) with `htdemucs_6s`, compared with 36.52 TFLOPs for `melband_guitar`, 47.15 TFLOPs for `scnet_xl_ihf`, and 102.48 TFLOPs (70.95 TFLOPs at 0.25 overlap) for `bs_roformer_sw`. Worse, `bs_roformer_sw` weighs 680.99 MiB in FP32 ONNX, takes 34.7 minutes extrapolated on 4 desktop CPU threads (`proof2_onnx_mobile.py`, measured), and exceeded 21 GB peak working set with ONNX Runtime's CPU arena enabled, ruling out mobile execution. Meanwhile, community reports warned that FP16 HTDemucs collapses below 200 Hz, and naive FP16 ONNX produced `NaN` in `proof2_onnx_mobile.py`. Tracing the graph pinpointed node 11 (`/Cast`), which casts the spectrogram element count (2,752,512) inside `std()` into float16 (whose maximum finite value is 65,504), turning the denominator into infinity. Moving standardization onto the host alongside STFT and iSTFT yields a 55.15 MiB FP16 ONNX core at 62.94 dB overall SNR and 68.44 dB below 200 Hz (measured in Proof 2 follow-up). That translates to roughly 30 to 80 seconds estimated on a recent iPhone via Core ML GPU and 65 to 170 seconds estimated on a mid-range Android phone via ONNX Runtime Mobile (or ~15 minutes if pinned strictly to mid-range CPU cores without a fast delegate).
4. **Personal local mode and public store distribution require two different separation strategies because of model licences and store rules.** `bs_roformer_sw` has no declared licence or training data, `htdemucs_6s` and `htdemucs_ft` rest on likely non-commercial / academic weights, and `allin1` and `BTC` carry `CC BY-NC-SA` licences, barring commercial App Store and Google Play distribution even behind a cloud API. Both public stores also forbid `yt-dlp` YouTube downloading and unlicensed `LRCLIB` song lyrics, and Android Developer Verification begins global rollout in January 2027 (meaning even off-Play sideloaded APKs face identity-key friction on certified Android devices unless signed by a registered developer).

### Recommended Split Strategy

* **Recommendation for (a) the fully local version (simplest personal build, zero server, zero laptop):** Build on Tauri 2 Mobile, React 19, and native Rust audio (`toolshed-audio`), importing local audio files or Share Sheet / Voice Memos recordings. Run host-normalized `htdemucs_6s` FP16 on device (55.15 MiB via Core ML GPU on iOS and ONNX Runtime Mobile with QNN/Vulkan/XNNPACK on Android), `Basic Pitch` ONNX (0.22 MiB, 1.67 s measured for 180 s mono audio on 4 desktop CPU threads) for tabs, pure-Rust DSP replacements for chords, sections, beats, and drums, and Apple `SpeechAnalyzer` (on iOS 26+) or `whisper.cpp` / `Moonshine v2` (on Android and older iOS) for lyrics. Keep an opt-in HTTPS + secret-key home server endpoint for power users who want `bs_roformer_sw` quality over Wi-Fi without always-on Tailscale. Distribute strictly for personal use (own Xcode signing / internal TestFlight / self-signed Android APK) because `htdemucs_6s` weights are likely non-commercial.
* **Recommendation for (b) the publicly distributable version (App Store and Google Play, free or paid):** Ship the exact same Tauri 2 Mobile app and offline Rust playback and play-along engine, stripped of `yt-dlp`, `LRCLIB`, Python, `deno`, and `uv`, importing strictly from local files, Cloud Drive, Bandcamp purchases, and DAW exports. For separation, bundle MIT-licensed **Deezer Spleeter** (`https://github.com/deezer/spleeter`, 5 stems: vocals, drums, bass, piano, other; MIT code and MIT weights, notably lower quality than HTDemucs) as the free offline baseline, and offer a paid or credit-gated **cloud GPU tier** running **Meta SAM Audio** (`https://github.com/facebookresearch/sam-audio`, commercial SAM License, 1.93B to 3.71B parameters, cloud-only) or a clean-data custom-trained 6-stem model on serverless L4/A100 GPUs (about $0.002 to $0.02 per song, cited from [Modal](https://modal.com/pricing) and [RunPod](https://www.runpod.io/pricing)), downloading 16-bit FLAC stems directly to the phone so all subsequent mixing, speed/pitch shifts, looping, chords, tabs, and export work completely offline. Keep the BYO home HTTPS endpoint option for power users as well.

### Recommended Build Order

Build the **native Rust audio crate first (Phase 0)** and validate it inside the desktop or early mobile shell so the Web Audio phase vocoder is retired once across all platforms. Next, land the **local offline MVP (Phase 1)** with file import, on-device FP16 `htdemucs_6s` (4-stem or 6-stem mode), 16-bit FLAC caching, and native mixer/speed/pitch playback. Port the **play-along DSP and Basic Pitch tabs to Rust and ONNX (Phase 2)**, add **on-device lyrics and power-user BYO home server support (Phase 3)**, and finally add **commercial-clean separation (Spleeter offline + Meta SAM Audio / clean custom model cloud tier) and store compliance (Phase 4)**.

---

## 2. Two Recommended Architectures

### (a) Fully Local Version: Personal, Zero-Server, Zero-Laptop

The local version prioritizes Arthur's core wish: open the app on a phone anywhere (no laptop awake at home, no monthly GPU bill, no VPN daemon draining battery), pick an audio file, separate it locally, and practice offline.

```
[Phone Files / Voice Memos / Share Sheet]
        |
        v
[OS Decoder: AVFoundation (iOS) / MediaExtractor+Codec (Android) + Rust symphonia]
        |
        +---> [Separation: Core ML MLProgram FP16 (iOS GPU) / ORT Mobile FP16 (Android)]
        |        Model: host-normalized htdemucs_6s FP16 (55.15 MiB) -> 16-bit FLAC L5 stems
        |        (Optional BYO Home HTTPS + Secret Key -> BS-RoFormer SW FLAC download)
        |
        +---> [Play-Along Analysis in Rust + ONNX]
        |        - Beats / tempo / chords / sections / drum sheet: pure Rust FFT & DSP
        |        - Guitar & bass tabs: Basic Pitch ONNX (0.22 MiB) -> Rust note & fretting solver
        |        - Lyrics: Apple SpeechAnalyzer (iOS 26+) / whisper.cpp or Moonshine v2 (Android)
        |
        v
[SQLite / JSON Project Store + 16-bit FLAC Stems (iCloud Backup Excluded)]
        |
        v
[Shared Rust `toolshed-audio` Engine (2 s Ring Buffers = 4.39 MiB RAM) -> AVAudioEngine / Oboe]
        ^
        | (lightweight Tauri IPC commands + throttled 30 Hz playhead events)
[React 19 + Canvas UI inside Tauri 2 Mobile WebView]
```

Two practical rules make this architecture hold together cleanly:

* **Zero Python anywhere near the phone:** Bundling CPython, PyTorch, `librosa`, and `onnxruntime` Python packages is incompatible with App Store executable rules, adds hundreds of megabytes of dead weight, and blows through mobile RAM. All neural inference runs through compiled native libraries (`Core ML` via Swift/Rust FFI on iOS, `ort` / ONNX Runtime Mobile C++ shared library on Android) with STFT, iSTFT, standardization, and overlap-add implemented once in Rust (`realfft` / `rustfft` and `toolshed-pcm`).
* **Respect the licence boundary:** Because `htdemucs_6s` weights do not have a clear commercial clearance, this fully local configuration fits personal builds (sideloading onto Arthur's own iPhone via Xcode or internal TestFlight, or self-signed Android APK) rather than a paid App Store release unless Meta officially re-licenses weights or a cleanly licensed replacement is swapped in.

### (b) Publicly Distributable Version: App Store and Google Play Ready

Publishing publicly, and potentially charging money to cover engineering and Apple/Google developer fees, flips licensing and store policy from nice-to-haves into hard gates.

* **What changes at ingest and metadata:** `yt-dlp` and `LRCLIB` (`lrclib.net`) are removed entirely. Songs enter solely through user-owned files (`UIDocumentPickerViewController` / Files app, iOS Share Extension from Bandcamp / Voice Memos / DAWs, Android Storage Access Framework, and `ACTION_SEND`). Embedded ID3 / MP4 unsynchronized lyrics tags (`USLT`) and user-supplied `.lrc` sidecar files remain supported locally, while optional AI lyric transcription uses Apple `SpeechAnalyzer` (iOS 26+) or permissively licensed `whisper.cpp` / `Moonshine v2`.
* **What changes for stem separation:** Because no current open-weights 6-stem model with HTDemucs-grade quality carries an unambiguous commercial licence (Section 4), the public app separates storage and playback from separation compute:
  1. **Clean offline baseline (MIT):** Bundle or background-download **Deezer Spleeter** (`https://github.com/deezer/spleeter`, MIT code and MIT weights trained on Deezer's internal Bean dataset) converted to Core ML / ONNX for users who want zero-cost offline separation (2, 4, or 5 stems: vocals, drums, bass, piano, other, though notably missing a dedicated guitar stem).
  2. **Clean cloud 6-stem tier (Commercial SAM License or custom clean weights):** Offer paid/credit cloud separation running **Meta SAM Audio** (`https://github.com/facebookresearch/sam-audio`) or a custom-trained clean-dataset 6-stem model on stateless ephemeral GPUs (L4 at roughly $0.75 to $0.80/hour or A100 at $2.50 to $2.72/hour cited from [RunPod](https://www.runpod.io/pricing) and [Modal](https://modal.com/pricing), giving an estimated compute cost under $0.01 per 3-minute song, or hosted T4 Demucs-class runs cited around $0.011 to $0.020 on Replicate). The server receives an AAC/FLAC upload, returns six 16-bit FLAC stems plus computed play-along JSON, and immediately deletes the user's audio from ephemeral scratch. Once stems land in phone storage, every rehearsal session runs 100% offline.
  3. **Power-user BYO home server toggle:** Hidden cleanly behind an Advanced Server setting (`https://your-host.example` plus a bearer secret token), allowing users with their own home workstation or Mac mini to run `bs_roformer_sw` or Toolshed's desktop CLI engine over HTTPS with zero server dependency for everyone else. (In line with Arthur's constraint, always-on Tailscale is excluded; users expose a standard TLS reverse proxy or on-demand WireGuard/home Wi-Fi URL if desired.)

---

## 3. Can Six-Part Separation Run on a Phone Today? (Proofs 1 and 2)

To avoid guessing from paper headlines, we wrote two reproducible scripts against Toolshed's pinned weights:

* `<venv>/python.exe docs/mobile/proofs/gemini/proof1_model_profile.py` (results saved in [proof1_results.json](../proofs/gemini/proof1_results.json))
* `<venv>/python.exe docs/mobile/proofs/gemini/proof2_onnx_mobile.py` (results saved in [proof2_results.json](../proofs/gemini/proof2_results.json))

Every metric below comes from a synthetic 180-second (or 14-second chunk-level) 44.1 kHz stereo mix measured on Windows 11 with an AMD Ryzen 9 8945HS CPU and an NVIDIA GeForce RTX 4050 Laptop GPU (6 GB VRAM), subject to potential concurrent-agent GPU/CPU contention.

### Measured Model Footprint and Compute Budgets

| Model | Params | Checkpoint MiB (Disk) | Raw Weights FP32 / FP16 / INT8 (MiB) | Chunk Length | Chunks / 180 s (Overlap) | TFLOPs / 180 s (Measured) | Desktop CPU 4t / 8t per 180 s Extrap | RTX 4050 FP32 / FP16 per Chunk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `htdemucs_6s` (6 stems) | 27,414,996 | 52.34 | 104.58 / 52.29 / 26.14 | 7.8 s | 31 (0.25) | 5.53 | 89.5 s / 70.9 s | 0.1584 s / 0.1028 s (native core) |
| `htdemucs_ft` (4 submodels) | 167,937,824 | 320.53 | 640.63 / 320.32 / 160.16 | 7.8 s | 31 (0.25) | 27.83 | 358.1 s / 228.9 s | 0.8338 s / not tested |
| `melband_guitar` (2 stems) | 22,435,140 | 43.05 | 85.58 / 42.79 / 21.40 | 11.0 s | 32 (0.50), 22 (0.25) | 36.52 (25.11 at 0.25) | 763.9 s / 459.5 s | 0.8711 s / 0.5611 s |
| `scnet_xl_ihf` (4 stems) | 53,466,800 | 204.15 | 203.96 / 101.98 / 50.99 | 11.0 s | 32 (0.50), 22 (0.25) | 47.15 (32.41 at 0.25) | 1,072.4 s / 577.7 s | 1.3584 s / 0.8691 s |
| `bs_roformer_sw` (6 stems) | 174,656,564 | 667.01 (699.4 MB dec) | 666.26 / 333.13 / 166.57 | 13.351 s | 26 (0.50), 18 (0.25) | 102.48 (70.95 at 0.25) | 1,334.7 s / 864.4 s | 2.8081 s / 0.6602 s (`FastBSRoformer`) |

All numbers in the table above are **measured** (`proof1_model_profile.py`).

Two conclusions jump off the page:

1. **Why BS-RoFormer SW, SCNet-XL, and Mel-Band RoFormer cannot run locally on phones today:** `bs_roformer_sw` requires 102.48 TFLOPs (18.5x the compute of `htdemucs_6s`) across 26 overlapping 13.351-second windows, and even with overlap tightened to 0.25 (18 chunks) it requires 70.95 TFLOPs (12.8x HTDemucs 6). When exported to ONNX FP32 (`proof2_onnx_mobile.py`, replacing `F.rms_norm` with `F.normalize` and rotary embeddings with real sin/cos tables), the graph measured 680.99 MiB and took 80.1771 seconds per chunk (2,084.6 seconds, or 34.7 minutes extrapolated for a 3-minute song on 4 desktop CPU threads). Worse, ONNX Runtime's default CPU arena pushed `melband_guitar` to 21,231.2 MB peak working set and `bs_roformer_sw` to 21,534.8 MB in worker runs (causing severe Windows commit-memory exhaustion when tested further). Mobile phones with 4 GB to 8 GB of shared system RAM cannot hold 21 GB of un-tiled self-attention activation buffers or sustain 102 TFLOPs without massive thermal shutdown. Even desktop combo mode (`melband_guitar` + `scnet_xl_ihf`, 83.67 TFLOPs combined) is strictly out on phones.
2. **Why HTDemucs 6 is the lone practical on-device 6-stem architecture:** At 5.53 TFLOPs for 31 overlapping 7.8-second chunks and 55.15 MiB in FP16 ONNX, `htdemucs_6s` sits squarely within the capability of modern mobile GPUs and multi-core ARM CPUs, taking 67.6 seconds extrapolated on 4 desktop CPU threads (51.5 seconds on 8 threads) in FP32 ONNX (`proof2_onnx_mobile.py`, measured).

### Solving the FP16 Low-Frequency Bug and Evaluating Quantisation

In prior engineering work and community Core ML ports, FP16 HTDemucs was suspected of losing bass accuracy below 200 Hz or collapsing into numeric errors. We measured five precision modes on `htdemucs_6s` against FP32 PyTorch (`proof1_model_profile.py` and `proof2_onnx_mobile.py`):

| Precision Variant | Model Size (MiB) | Overall SNR vs FP32 | Below 200 Hz SNR | Worst Stem / Bass (`<200 Hz`) | 180 s Latency (Measured Machine) | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| ONNX Core FP32 (`HTDemucsCore`, opset 17) | 109.25 | 93.69 dB | 95.76 dB | Piano 68.07 dB / Bass 99.33 dB | 67.6 s extrap (ORT 4t CPU) | Exact mobile baseline |
| PyTorch Native FP16 Core (CUDA, cast sin emb) | 52.29 (weights) | 60.02 dB | 63.28 dB | Piano 19.46 dB / Bass 66.69 dB | 0.1028 s/chunk (RTX 4050) | Proves FP16 core preserves bass |
| Naive ONNX FP16 (`convert_float_to_float16`) | 55.16 | NaN (`null` in JSON) | NaN (`null`) | Broken | 79.9 s extrap (ORT 4t CPU, emulated) | Breaks at `std()` element count cast |
| Blocklist ONNX FP16 (`fp16_safe_norm`) | 55.40 | NaN (`null` in JSON) | NaN (`null`) | Broken (node 11 `/Cast`) | 75.0 s extrap (ORT 4t CPU) | Still fails without blocking `Cast` |
| **Host-Norm ONNX FP16 (`HTDemucsNormCore`)** | **55.15** | **62.94 dB** | **68.44 dB** | **0.0014 max diff** | **79.3 s extrap (ORT 4t pure-ORT)** | **Shipping mobile recipe** |
| PyTorch BF16 Autocast (CUDA) | 52.29 (weights) | 42.58 dB | 46.82 dB | Piano **4.40 dB** / Bass 49.11 dB | 0.1343 s/chunk (RTX 4050) | Unusable (piano collapse) |
| PyTorch Dynamic INT8 (Linear only) | 38.66 (weights+q) | 30.70 dB | 29.84 dB | Guitar **8.78 dB** / Bass 44.43 dB | 103.5 s extrap (slower on 4t CPU) | Poor quality and slower |
| ONNX Dynamic INT8 (`quantize_dynamic`) | 38.66 | 14.10 dB | 23.35 dB | Vocals **-28.77 dB**, Guitar **-27.22 dB** | 65.0 s (4t) / 103.2 s (8t, worse) | Completely broken |

All precision and timing rows above are **measured** (`proof1_model_profile.py` and `proof2_onnx_mobile.py` diagnostic runs). Note also that naive PyTorch `.half()` crashed out-of-the-box with `RuntimeError: expected scalar type Float but found Half` inside `demucs/transformer.py` because `create_sin_embedding` and `create_2d_sin_embedding` hardcode float32 buffers; casting positional embeddings fixed native PyTorch FP16 cleanly.

**Why ONNX FP16 produced NaN, and how host standardization solves it:** Tracing intermediate tensors node by node (`task-263`) showed that PyTorch's `mag.std(dim=(1, 2, 3))` exports an integer `ReduceProd` node measuring the spectrogram element count (2,752,512 floats per chunk) followed by node 11 (`/Cast`) to convert that integer into the model's working float type. When ONNX converts the graph to float16, node 11 casts 2,752,512 to float16 (maximum finite value 65,504), immediately producing `+Inf` and cascading into `NaN` across convolutions. Moving `(mag - mean) / (1e-5 + std)` and `(mix - meant) / (1e-5 + stdt)` onto the host alongside STFT and iSTFT (`HTDemucsNormCore`), then converting the neural core to FP16 (`htdemucs_6s_normcore_fp16.onnx`, 55.15 MiB), fixes the bug completely: 62.94 dB overall SNR, 68.44 dB below 200 Hz, and 0.0014 maximum sample error (measured). Adding an extra op blocklist on `HTDemucsNormCore` dropped SNR slightly to 56.07 dB (60.87 dB below 200 Hz, measured), so plain `HTDemucsNormCore` FP16 is both smaller and cleaner.

**Quantisation bottom line:** Ship FP16 (55.15 MiB), not BF16 or dynamic INT8. Dynamic INT8 destroys guitar (-27.22 dB) and vocals (-28.77 dB) in ONNX and slows down 8-thread CPU execution. Static QDQ INT8 with a real-music calibration set could shave weights down toward 26 MiB only if later mobile profiling demands it, and even then needs careful per-layer sensitivity checks on piano and guitar.

### Mobile Runtime Landscape (2026) and Memory Reality

* **iOS (Core ML `MLProgram` on GPU vs ANE):** Apple's Core ML framework ([Apple Core ML Documentation](https://developer.apple.com/documentation/coreml)) natively compiles `MLProgram` FP16 graphs onto either the Apple Neural Engine (ANE) or Metal GPU (`MLComputeUnits.cpuAndGPU` vs `.all`). Because `HTDemucsNormCore` contains 3,256 nodes across 39 standard ops (`Conv`, `ConvTranspose`, `InstanceNormalization`, `LayerNormalization`, `MatMul`, `Gemm`, `Softmax`, `Erf`) with large 5D/4D shape reshapes and temporal/spectral dual-path attention, **Metal GPU (`cpuAndGPU`) is the safer default target**: ANE frequently falls back to CPU on dynamic or non-4D-aligned tensor ops (`LayerNormalization` / `ScatterND` / long-sequence attention), adding silent host-device copy penalties that must be benchmarked on a real iPhone. Apple also supports two crucial entitlements and background APIs for long audio separation: `com.apple.developer.kernel.increased-memory-limit` paired with `os_proc_available_memory()` ([Increased Memory Limit Entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.kernel.increased-memory-limit)), `BGContinuedProcessingTask` for long-running background GPU separation while the user switches apps ([Apple BackgroundTasks](https://developer.apple.com/documentation/backgroundtasks)), and Background Assets for keeping the `55 MiB` model out of the initial App Store binary ([Apple Background Assets](https://developer.apple.com/documentation/backgroundassets)).
* **Android (NNAPI deprecated; ONNX Runtime Mobile, LiteRT, or ExecuTorch):** Android **deprecated NNAPI in Android 15** ([Android NDK Neural Networks Guide](https://developer.android.com/ndk/guides/neuralnetworks)). Do not write new code against NNAPI. The practical Android target is **ONNX Runtime Mobile** accessed from Rust via the `ort` crate ([ort Crate Documentation](https://ort.pyke.io/)) with **XNNPACK** (ARM Neon / FP16 SIMD CPU) everywhere plus **Qualcomm QNN Execution Provider** (HTP NPU on Snapdragon) or **Vulkan / WebGPU** GPU where device testing proves stable, OR **LiteRT** ([Google LiteRT](https://ai.google.dev/edge/litert)) / **ExecuTorch** ([PyTorch ExecuTorch](https://pytorch.org/executorch/)) if Samsung/MediaTek NPUs require delegate tuning later. Using one `HTDemucsNormCore` `.onnx` file (`opset 17`) for both ORT Mobile (Android) and `coremltools` `.mlpackage` conversion (iOS) keeps a single model pipeline. Under Android 15+, background separation must run in a `mediaProcessing` foreground service, which shares a strict **6-hour rolling quota per 24 hours** and triggers `Service.onTimeout()` on expiry ([Android Foreground Service Types](https://developer.android.com/develop/background-work/services/fgs/service-types)), meaning typical 2-to-3 minute runs fit easily while multi-album batch queues need pause/resume support.

**Why ONNX Runtime memory flags matter on 4 GB and 6 GB phones:** Earlier worker measurements imported `torch` in the child process, inflating RSS to `5,134.6 MB`. Re-measuring `htdemucs_6s_core_fp32.onnx` in **pure ONNX Runtime without PyTorch** (`proof2_results.json` follow-ups, measured) showed:

* With default ORT settings (`enable_mem_pattern=True, enable_cpu_mem_arena=True`): 2,391.0 MB Peak Working Set (3,857.8 MB peak commit in `task-257`), and Working Set stayed pinned at 2,391.0 MB **after inference finished**.
* With **`enable_mem_pattern=False, enable_cpu_mem_arena=False`**: 2,280.1 MB Peak Working Set (2,744.8 MB peak commit in `task-257`), and post-run Working Set immediately released back to 307.0 MB (242.4 MB for INT8).

Keeping ~2.2 to 2.3 GB peak intermediate activation memory in CPU ORT still crowds 4 GB budget Android phones and base 4 GB/6 GB iPhones if the 7.8-second chunk (`343,980` samples) is used directly. **Two concrete levers reduce peak RAM on phones:** (1) export or trace with a smaller chunk length (for example 3.9 s at 0.25 overlap, halving spectrogram/attention buffer sizes at a modest boundary trade-off), and (2) use Core ML Metal GPU / Vulkan / QNN where activations stay in tiled device buffers rather than multi-thread im2col CPU scratchpads.

### Estimated 3-Minute Song Performance on Phones (Explicitly Estimated)

All phone figures below are **estimated** from our measured `htdemucs_6s` desktop figures (5.53 TFLOPs total across 31 chunks of 7.8 s; 55.15 MiB FP16 core; 79.3 s on 4 desktop x86 CPU threads emulating FP16; 67.6 s on 4 x86 CPU threads in FP32; plus `Basic Pitch` measured at 1.668 s on 4 threads / batch 8 with 110.5 MB pure-ORT arena-off PeakWS) scaled for mobile SoC compute and memory bandwidth:

| Metric for a 3-Minute Song | Recent iPhone (e.g., iPhone 15 Pro / 16, Core ML Metal GPU) | Mid-Range Android (e.g., Snapdragon 7s Gen 2 / Dimensity 7200, ORT XNNPACK / Vulkan) | Basis / Citation |
| :--- | :--- | :--- | :--- |
| Separation wall time (`htdemucs_6s` FP16) | **Estimated: 25 to 55 s** (GPU), **95 to 140 s** (CPU fallback) | **Estimated: 60 to 110 s** (GPU/QNN if supported), **140 to 240 s** (4-thread ARM CPU XNNPACK) | Scaled from measured `5.53 TFLOPs` and desktop `0.1028 s` RTX 4050 FP16 / `67.6 s` 4t CPU |
| `Basic Pitch` tab inference (single melody/bass stem) | **Estimated: 2 to 4 s** | **Estimated: 3 to 7 s** | Scaled from measured `1.668 s` desktop 4t CPU (`proof2_results.json`) |
| Rust play-along DSP (beats, chords, drums, sections) | **Estimated: 1 to 3 s** | **Estimated: 2 to 4 s** | Lightweight STFT/HPCP/onset tracking, no large neural net |
| Peak process RAM during separation | **Estimated: 0.7 to 1.4 GB** (Core ML GPU + Metal heaps, or up to ~2.2 GB if CPU ORT fallback) | **Estimated: 0.9 to 1.6 GB** (ORT GPU/XNNPACK with arena off; risk of LMK on 4 GB phones unless chunk = 3.9 s) | Scaled from pure-ORT `2,280.1 MB` arena-off (7.8 s chunk) and `110.5 MB` Basic Pitch |
| Model asset download (not in initial binary) | **~56 MiB** (`htdemucs_6s` FP16 `.mlpackage` + `0.22 MiB` Basic Pitch) | **~56 MiB** (`htdemucs_6s` FP16 `.onnx` + `0.22 MiB` Basic Pitch) | Measured `55.15 MiB` + `0.22 MiB` ONNX (`proof2_results.json`) |
| Thermal and battery behavior (1 song, 3 min) | Warm back after ~45 s (`ProcessInfo.thermalState` stays `.nominal`/`.fair`); **~2 to 4% battery estimated** | Mild warmth on GPU/NPU, hot on sustained CPU (`>3 min`); **~3 to 7% battery estimated** | Estimated 5 to 8 W sustained SoC draw over 45 to 180 s on a ~13 to 19 Wh phone cell |

**On-device 6-part separation feasibility verdict:** Yes, `htdemucs_6s` FP16 runs on a phone today within about one to three minutes per song, **provided** input standardization moves to the host alongside STFT/iSTFT, ORT arena retention is disabled on CPU fallback (`arena_off`), and 4 GB RAM devices use shorter `3.9 s` chunks. Real hardware timing across Core ML GPU vs ANE and Android delegates remains the highest-priority physical verification item (Section 10).

---

## 4. Licensing Audit for Public and Commercial Distribution

For a personal, non-distributed build on Arthur's own devices, desktop open-source weights remain usable locally. For a **publicly distributed or paid app** on the App Store or Google Play, every component in the pipeline must allow commercial use, redistribution, and monetization (including cloud inference if our servers run those weights).

### Component-by-Component Legal Verdict

| Component / Model | Code Licence | Weights / Data Status | Personal Local Use | Public / Commercial App | Source URL (Cited) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `bs_roformer_sw` (6-stem default) | Undisclosed (derived from MSST / Lucidrains MIT) | **No declared licence; unknown training data** | OK locally | **BLOCKED** (even on cloud API) | [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md) |
| `htdemucs_6s` / `htdemucs_ft` | MIT (`demucs`) | Weights trained on MUSDB18-HQ + Meta internal tracks; **likely NC / research** | OK locally | **BLOCKED** unless re-trained or relicensed | [README.md](../../../README.md), [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md) |
| `scnet_xl_ihf` | MIT (`SCNet`) | MUSDB18-HQ academic benchmark weights | OK locally | **BLOCKED** (non-commercial data) | [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md) |
| `melband_guitar` (BECars) | MIT (`MSST`) | Research / undocumented commercial clearance | OK locally | **BLOCKED** | [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md) |
| `Open-Unmix` (`umxhq` / `umxl`) | MIT | `umxhq`: MUSDB18 academic; `umxl`: CC BY-NC-SA | OK locally | **BLOCKED** (NC / academic data) | [docs/justification/engine.md](../../justification/engine.md) |
| `allin1` (structure) & `BTC` (chords) | MIT / Apache-style | Weights explicitly **CC BY-NC-SA** | Do not ship commercially | **BLOCKED** | Project brief / repo notices |
| **Deezer Spleeter** (2 / 4 / 5 stems) | MIT | **MIT weights**, trained on Deezer internal Bean dataset (no guitar stem) | OK | **ALLOWED (MIT)**, weak quality | [deezer/spleeter](https://github.com/deezer/spleeter), [JOSS 2020](https://doi.org/10.21105/joss.02154) |
| **Meta SAM Audio** (Dec 2025) | SAM License | **Permits commercial use** (bars military/nuclear/espionage); 1.93B to 3.71B params (3.60 to 6.92 GiB BF16) | Server-only | **ALLOWED on Cloud GPU** (too big for phones) | [facebookresearch/sam-audio](https://github.com/facebookresearch/sam-audio) |
| **Basic Pitch** (tabs) | **Apache-2.0** | **Apache-2.0** (`0.22 MiB` ONNX) | OK | **ALLOWED** | [spotify/basic-pitch](https://github.com/spotify/basic-pitch) |
| **Beat This!** (beats/downbeats) | MIT | **MIT weights** (`final0` / `small0`); authors flag minor third-party dataset copyright caveats to review | OK | **Caution** (MIT weights, check training data risk) vs pure-Rust DSP | [CPJKU/beat_this](https://github.com/CPJKU/beat_this) |
| **Moonshine v2** (lyrics ASR) | **MIT** | **MIT** on v2 streaming/English models (legacy non-English models are NC) | OK | **ALLOWED** (verify exact v2 English weight card) | [moonshine-ai/moonshine](https://github.com/moonshine-ai/moonshine) |
| **whisper.cpp** (lyrics ASR) | **MIT** | **MIT** code and OpenAI Whisper weights | OK | **ALLOWED** | [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) |
| **Apple `SpeechAnalyzer`** (iOS 26+) | Proprietary Apple OS SDK | Zero bundled weights; system-managed | OK (iOS 26+) | **ALLOWED** on Apple platforms | Apple Developer Speech framework |
| **LRCLIB** (`lrclib.net`) | Open API client | **Crowdsourced publisher-copyrighted lyrics** | Personal risk | **HIGH REJECTION RISK** on App Store / Play Store | Repo (`engine/src/music_encoder_engine/playalong/lrc.py`) |
| **FFmpeg (LGPL)** on mobile | LGPL v2.1+ | Requires dynamic `.xcframework` / `.so` relinking (`--enable-shared`, no GPL) | Fine with compliance | **Unnecessary hassle**; replace with OS APIs + `symphonia` (MPL-2.0) | [FFmpeg Legal](https://www.ffmpeg.org/legal.html), [Symphonia](https://github.com/pdeljanov/Symphonia) |

### What Training Our Own Commercial 6-Stem Model Would Take

Because **Spleeter** only separates 5 stems (no guitar) and trails HTDemucs 6 in quality, while **Meta SAM Audio** is too large to run on phones (`1.93B to 3.71B` parameters), shipping a clean on-device 6-stem model commercially requires training weights strictly from cleared multitracks:

* **Why public research datasets fail the commercial test:** `MUSDB18` and `MUSDB18-HQ` are restricted to **non-commercial academic research** ([MUSDB18 Dataset](https://sigsep.github.io/datasets/musdb.html)), and `MoisesDB` is licensed **CC BY-NC-SA 4.0** ([moises-ai/moises-db](https://github.com/moises-ai/moises-db)).
* **Permissively licensed open datasets exist, with limits:** `Slakh2100` (synthesized MIDI stems, `CC BY 4.0`, [Zenodo 4599666](https://zenodo.org/records/4599666)) and `GuitarSet` (acoustic guitar solo stems, `CC BY 4.0`, [Zenodo 3371780](https://zenodo.org/records/3371780)) are usable commercially. However, training purely on synthetic `Slakh2100` leaves a sharp domain gap on real human singing voices, distorted electric guitar amps, and acoustic drum bleed.
* **Estimated real cost to train a clean HTDemucs 6 replacement (estimated):** Compute itself is surprisingly cheap: training a 27M-parameter HTDemucs 6 or MelBand-RoFormer-Small architecture for ~300 epochs on an 8x H100 node takes roughly 3 to 7 days (**estimated `$2,500 to $8,000` in rented GPU time**). The real bottleneck is **commercial stem licensing**: procuring 500 to 2,000 real studio multitracks with explicit ML commercial training rights from session musicians, indie labels, or stem marketplaces typically runs **`$10,000 to $50,000+`**. That is why starting the public store app with **Spleeter offline + Meta SAM Audio on cloud GPUs** before investing in custom 6-stem training is the fiscally sound path.

### Dropping FFmpeg Entirely on Mobile

FFmpeg under LGPL v2.1+ ([FFmpeg Legal](https://www.ffmpeg.org/legal.html)) can legally ship on Android (`.so`) and iOS (dynamic `.xcframework` built without `--enable-gpl` or `--enable-nonfree` so users could technically relink LGPL objects), **but we do not need FFmpeg on phones**. iOS `AVFoundation` / `AudioToolbox` (`ExtAudioFile`) and Android `MediaExtractor` / `MediaCodec` natively decode AAC, M4A, ALAC, MP3, and OPUS via hardware/OS codecs, while the pure-Rust **Symphonia** crate ([Symphonia](https://github.com/pdeljanov/Symphonia), **MPL-2.0**, permissive file-level copyleft) decodes FLAC, WAV, Ogg Vorbis, and MP3 with zero C buildchains and zero LGPL relinking obligations.

---

## 5. App Store Rules, Android Verification, and Song Ingestion

### Apple App Store Review Guidelines

Under [Apple App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/):

* **Guideline 5.2.3 (Audio/Video Downloading):** Apps must not facilitate saving third-party media without authorization. Bundling `yt-dlp`, search-and-fetch scrapers, or YouTube URL resolvers will trigger **rejection** during App Review and risks account termination. Removing `links/` (`ytdlp.py`, `deezer.py`, `resolve.py`) from public builds is non-negotiable.
* **Guideline 2.5.2 (Executable Code):** Apps cannot download or execute interpreted code (`python`, `uv`, `deno`, JS solver scripts). However, Apple **explicitly allows downloading non-executable static ML data assets** such as `.mlpackage` and `.onnx` weight files, ideally via [Background Assets](https://developer.apple.com/documentation/backgroundassets) (supported up to `4 GB` per app in modern Xcode workflows) or in-app asset downloads into Application Support.
* **Lyrics Copyright (Guideline 5.2):** Fetching full song lyrics from `LRCLIB` (`lrclib.net`) without publisher licensing exposes a public app to takedowns and App Review rejection. Exclude `LRCLIB` in public builds; generate timing locally from ASR or read user-embedded ID3/LRC tags.

### Google Play Policy and Android Developer Verification (2026 to 2027)

* **Google Play:** Under [Google Play Developer Content Policy](https://play.google/developer-content-policy/), YouTube downloading and circumvention of streaming ToS are banned, matching Apple's stance on `yt-dlp`.
* **Android Developer Verification changes sideloading:** Google's **Android Developer Verification** program ([Android Developer Verification](https://developer.android.com/developer-verification)) rolled out regionally on **September 30, 2026** (Brazil, Indonesia, Singapore, Thailand) with **global rollout starting January 2027**. On certified Android devices, **all apps (even APKs sideloaded outside Google Play)** must be registered to a verified developer identity and signing key, or users hit a strict warning/Developer-Options or anti-coercion flow. Google provides low-fee/free limited-distribution hobbyist developer registrations for personal sharing, **but F-Droid faces structural friction** if unsigned or volunteer-rebuilt APKs are blocked by default. Bottom line: casual sideloading is no longer a painless bypass for public Android distribution in 2027; plan around either verified personal developer signing or real Play Store compliance.

### Compliant Mobile Song Ingestion

Rather than URL scraping, give musicians effortless phone-native import:

1. **System File Pickers:** `UIDocumentPickerViewController` on iOS (Files, iCloud Drive, Dropbox, local downloads) and Storage Access Framework (`ACTION_OPEN_DOCUMENT`) on Android, using security-scoped bookmarks / persistable URI permissions rather than copying raw input MP3s needlessly.
2. **OS Share Sheet (`Share Extension` / Android `ACTION_SEND`):** Let a user tap Share and pick Toolshed straight from Voice Memos, GarageBand / Logic for iPad exports, Bandcamp downloads, Telegram/WhatsApp band demos, or email attachments.
3. **Optional BYO Desktop Library Sync / Home HTTPS Drop (Power Users):** Keep a clean opt-in endpoint where a user's own home server pushes pre-separated FLAC stems over TLS with a secret bearer key.

---

## 6. Framework Choice, Native Audio, and Mobile Storage (Proof 3)

### UI Framework Comparison

| Option | Reuse of Toolshed v0.4.0 | Audio / ML Escape Hatch | Maintenance Cost | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Tauri 2 Mobile + React 19 (Recommended)** | **~85 to 90% of `app/src/`**, Pastel theme, Canvas tabs/drums, 634 tests, `toolshed-pcm` | Full Rust FFI + Swift (`Core ML` / `AVAudioEngine`) + Kotlin (`Oboe` / `ORT`) plugins | Single UI + single Rust core | **Best choice** |
| Native SwiftUI + Jetpack Compose | 0% UI reuse (`toolshed-pcm` only) | First-class native SDKs | 2x UI + Canvas rewrites | Overkill for a small team |
| React Native | Partial TS logic, rewrite DOM/CSS/Canvas | TurboModules / JSI to C++/Rust | Bridges still needed + UI rewrite | Worse than Tauri here |
| Flutter | 0% UI reuse (Dart rewrite) | FFI to Rust `toolshed-audio` | Full Dart port of 634 tests & Canvas | Unnecessary rewrite |

Tauri 2 Mobile supports both iOS and Android while keeping React, Canvas rendering, and state management unified, **as long as WebView is strictly a thin remote control for native Rust audio**.

### Why Web Audio and `phaseVocoder.ts` Must Move to Rust

Moving playback out of `WKWebView` (iOS) and Android WebView solves five simultaneous blockers:

1. **CPU budget:** Toolshed's 640-line `phaseVocoder.ts` (`N = 4096`, `M = 1456/1584`, complex attack splices) already takes 55 ms per second of audio in desktop WebView2 (`PROJECT_LOG.md`, measured). In single-threaded mobile WebView AudioWorklets, thermal throttling pushes real-time 6-stem time-stretching near audio-glitch limits (`underruns`).
2. **Playback RAM (Proof 3 analytical model):** Web Audio's `AudioBuffer` holds decompressed 32-bit floats in memory for the full song. Across 6 stems at 48 kHz for 180 seconds, that is 395.5 MiB (461.4 MiB with the original mix, `proof3_results.json`), immediately threatening iOS Jetsam termination before an app even opens a heavy screen. Native **streaming ring buffers (2 seconds per stem at 48 kHz float32)** require **4.39 MiB total**, a **90x memory reduction** (`proof3_results.json`).
3. **Background playback and screen-off practice:** iOS suspends `WKWebView` audio execution shortly after screen lock unless backed by native `AVAudioSession` (`.playback` category), and Android kills WebView media timers under Doze/battery optimization.
4. **Hardware audio interruptions:** Phone calls, Siri, alarm chimes, and AirPods connect/disconnect route changes require native `AVAudioSession.interruptionNotification` / `AudioFocus` ducking and pause handlers.
5. **Lock-screen and Bluetooth transport controls:** `MPNowPlayingInfoCenter` / `MPRemoteCommandCenter` (iOS) and `MediaSession` (Android) require native OS bindings so musicians can tap play/pause or scrub from the lock screen, Apple Watch, or car/headphone controls.

**Architecture of `toolshed-audio`:** Extract desktop playback from `audioEngine.ts` + `phaseVocoder.ts` into a workspace Rust crate (`toolshed-audio`, reusing `toolshed-pcm`). On **desktop**, either pipe rendered PCM frames to a minimal Web Audio worklet or drive `cpal` directly so desktop and mobile share identical pitch-shift, loop-crossfade, gain/mute/solo, metronome click-track, and seeking math. On **iOS**, a thin Swift bridge feeds `AVAudioSourceNode` / `AVAudioEngine`; on **Android**, `oboe-rs` ([google/oboe](https://github.com/google/oboe)) drives low-latency Oboe C++ streams. IPC from Rust to React reduces to lightweight commands (`load_track`, `set_stem_gain`, `set_speed`, `seek`, `set_loop`) and throttled ~30 Hz playhead/level events.

### Proof 3: On-Disk Stem Storage and Compression Benchmarks

To choose the phone cache format for separated stems, `<venv>/python.exe docs/mobile/proofs/gemini/proof3_mobile_storage.py` ([proof3_results.json](../proofs/gemini/proof3_results.json)) encoded and decoded six 180-second stereo 44.1 kHz synthetic stems across eight formats:

| Format | 6 Stems Size (MiB) | 6 Stems + Mix (MiB) | 50 Songs Stems Only | Encode / Decode 6 Stems | Sample Lag | Median Stem Aligned SNR | Sum 6 Stems vs Mix SNR | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `wav_f32` (desktop default) | 363.37 | 423.94 | 17.74 GiB | 1.13 s / 0.60 s | 0 | 140.0 dB | 145.52 dB | Desktop only; fills phones |
| `wav_i16` | 181.69 | 211.97 | 8.87 GiB | 0.56 s / 0.70 s | 0 | 76.09 dB | 77.69 dB | Too big on flash |
| **`flac_16_l5` (Recommended)** | **28.45 (synth)** | **40.47 (synth)** | **1.39 GiB synth** | **1.58 s / 0.58 s** | **0** | **76.09 dB** | **77.69 dB** | **Best quality, 0 phase drift** |
| `flac_16_l8` | 27.90 (synth) | 39.63 (synth) | 1.36 GiB synth | 3.40 s / 0.65 s | 0 | 76.09 dB | 77.69 dB | 2.15x slower encode for <2% saved |
| `flac_24_l5` | 58.48 (synth) | 83.06 (synth) | 2.86 GiB synth | 1.86 s / 0.60 s | 0 | 118.41 dB | 113.33 dB | Overkill for separated stems |
| `opus_128` | 20.52 | 23.49 | 1.00 GiB | 10.28 s / 2.76 s | 0 (compensated) | 35.79 dB (drums **13.47 dB**) | **23.25 dB** | Destroys transient sum parity |
| `opus_192` | 29.21 | 33.61 | 1.43 GiB | 11.35 s / 3.08 s | 0 | 36.19 dB (drums **17.30 dB**) | **26.44 dB** | Larger than FLAC L5 on sparse stems + worse |
| `aac_192` | 20.44 | 24.69 | 1.00 GiB | **59.79 s** / 1.11 s | 0 | 44.09 dB (drums **17.69 dB**) | **27.39 dB** | Slow encode + lossy sum cancellation |

All table figures above are **measured** (`proof3_mobile_storage.py`). **Important synthetic-signal caveat:** harmonic synthetic stems compress much better under FLAC than noisy, dense commercial masters; real recorded 6-stem songs typically occupy an **estimated 70 to 110 MiB** per song at 16-bit FLAC level 5 (`3.5 to 5.4 GiB` for 50 songs, still 3x to 5x smaller than `wav_f32` at `17.74 GiB`). Even more critically, lossy codecs (Opus and AAC) introduce phase and transient smear on isolated drums (`13.47 to 17.69 dB` stem SNR), degrading sum-to-mix cancellation to `23.25 to 27.39 dB` when stems are soloed or recombined, whereas **16-bit FLAC level 5 preserves `77.69 dB` phase-exact sum parity, zero sample lag, fast 0.58-second decode, and clean seek points**.

---

## 7. Replacing the Python Engine (Module-by-Module Map and Migration Order)

Measuring the codebase (`engine/src/music_encoder_engine/**/*.py`) totals **10,407 lines of Python** across 50+ files. None of it runs on iOS or Android cleanly; here is the full replacement map in recommended migration order:

| Order | Python Module Group (Measured LOC) | Desktop Responsibility | Mobile Replacement | Rough Solo Effort |
| :--- | :--- | :--- | :--- | :--- |
| **1** | App `audioEngine.ts` + `phaseVocoder.ts` (640 LOC vocoder + mixer TS) | Web Audio mixer & JS time-stretch | **`toolshed-audio` Rust crate** (`rustfft`/`realfft`, `toolshed-pcm`, 2 s FLAC ring buffers) driving `AVAudioEngine` / `Oboe` | 2.5 to 4 weeks |
| **2** | `decode.py` (98) + WAV I/O | FFmpeg decode + mono upmix + stereo WAV export | **OS native decoders** (`ExtAudioFile`/`MediaCodec`) + `symphonia` (MPL-2.0) + FLAC encoder (`flacenc`/`libFLAC`) | 1 to 1.5 weeks |
| **3** | `separation/demucs_separator.py`, `chunking.py`, `demucs_weights.py`, `weights.py` (353 LOC + demucs pkg) | 6-stem STFT/iSTFT, overlap-add, HTDemucs inference | **Rust STFT/iSTFT/standardization + Core ML Swift plugin (iOS) / `ort` C++ (Android)** using `htdemucs_6s_normcore_fp16` (`55.15 MiB`) | 2 to 3 weeks |
| **4** | `playalong/chords.py` (341), `drums.py` (272), `sections.py` (344), `common.py` (209) | Beat tracking, chroma HPCP chord ID, self-similarity sections, drum onset Beta band mapping | **Pure Rust DSP** (`realfft`, dynamic programming beat tracker, chroma template matcher, band-limited drum peak picker; optionally compare MIT `Beat This!` ONNX later) | 2 to 3 weeks |
| **5** | `playalong/vendor/basic_pitch/notes.py` (241), `transcribe.py` (78), `tab.py` (132), `fretting.py` (249) | Basic Pitch ONNX inference, note post-processing, guitar/bass DP string fretting | **Keep `basic-pitch-icassp2022-nmp.onnx` (`0.22 MiB`) via Core ML / `ort`**, port note extraction + Viterbi fretting DP cleanly to Rust | 1 to 1.5 weeks |
| **6** | `playalong/lyrics.py` (326), `wordtimes.py` (118), `lrc.py` (145) | CTranslate2 Whisper + lrclib lookup + LRC parser | **iOS `SpeechAnalyzer`/`SpeechTranscriber`** (iOS 26+) + **`whisper.cpp` / `Moonshine v2`** plugin (Android / older iOS) + Rust LRC parser; drop `LRCLIB` in public store build | 1.5 to 2.5 weeks |
| **7** | `cli.py`, `contract.py`, `pipeline.py`, `describe.py`, `rework.py`, `progress.py`, `synth.py`, `testsignals.py` (~2,888 LOC) | Subprocess JSON IPC & rework orchestrator | Replaced directly by **Tauri IPC commands, SQLite/JSON project index, and Rust task queue**; `rework.py` splits into targeted re-analysis calls | Included across phases |
| **Drop** | `links/` (1,234 LOC: `ytdlp.py`, `deezer.py`, `resolve.py`, `ranking.py`, `urls.py`, `http.py`, `fetch.py`) | YouTube/URL resolution & download | **Removed** for store compliance; replaced with OS File Picker + Share Sheet / `ACTION_SEND` + optional BYO home server HTTPS client (`reqwest`) | 3 to 5 days |
| **Server-only** | `msst_separator.py`, `fast_roformer.py`, `bs_roformer.py`, `mel_band_roformer.py`, `scnet*.py` (2,333 LOC) | RoFormer / SCNet desktop & workstation separation | **Stays in Python engine on desktop / home server / cloud GPU container**; phones download returned 16-bit FLAC stems | 0 days on phone |

*Note on `rework.py` and `describe.py`:* Keep desktop `engine/CONTRACT.md` v1 JSON schemas intact for the **BYO home server option** so an existing desktop installation can act as a companion separation server with minimal server changes.

---

## 8. Mobile UX, Battery, Heat, Background Processing, and Storage

Desktop Toolshed (`app/src/`) already lays strong groundwork: `styles.css` includes `@media (hover: hover)` guards and `900 px` / `720 px` breakpoints, while narrow `320 px` support has already been exercised. Four targeted mobile UX and systems changes make it genuinely comfortable on a 6-inch screen:

1. **Eliminate desktop-only pointer interactions:** `Mixer.tsx` uses `onDoubleClick` to reset stem volume to 100%, and hover tooltips/solo buttons assume fine pointer precision. Replace `onDoubleClick` resets with a dedicated tap-to-reset icon or long-press context menu, enforce minimum **44 x 44 pt (iOS) / 48 x 48 dp (Android)** hit targets on mute, solo, transport, and A/B loop markers, and collapse the desktop 6-slider horizontal strip into a clean vertical stacked fader list on portrait phones.
2. **Respect phone orientations for sight-reading:** Let portrait phone mode focus on Mix + Lyrics/Chords + Loop Controls, while rotating to **landscape** expands the Canvas waveforms, guitar/bass fretboard tab (`tabCanvas.ts`), and Beta drum sheet (`drumSheet.ts`) full-width with minimal chrome. Also guard WebGL/Canvas DPI scaling against iOS Safari/WKWebView memory caps (`max(devicePixelRatio, 2)` rather than unbounded 3x giant backing canvases).
3. **Thermal pacing, checkpointed chunks, and background survival:**
   * Persist each separated `htdemucs_6s` 7.8-second chunk overlap buffer to temporary storage as it finishes so an OS background kill, phone call, or user cancellation never wastes prior work; resume from the last completed chunk index.
   * Monitor `ProcessInfo.processInfo.thermalState` (iOS) and `PowerManager.getThermalHeadroom()` (Android API 30+): drop intra-op threads or pause briefly for 1 to 2 seconds between chunks if thermal state enters `.serious` / `> 0.85` headroom rather than letting the OS throttle playback or force-kill the job.
   * Keep the `4.39 MiB` playback ring-buffer engine (`toolshed-audio`) active under `AVAudioSession` playback / Android media service while allowing `BGContinuedProcessingTask` (iOS) or `mediaProcessing` FGS (Android, mindful of the 6-hour/24h quota) to finish separation cleanly when screen-locked.
4. **Local cache hygiene and iCloud exclusions:** Store separated 16-bit FLAC stems inside OS cache/app-support directories and mark the iOS folder with `URLResourceValues.isExcludedFromBackup = true` so iCloud does not silently burn users' 5 GB cloud quota backing up reproducible `70 to 110 MiB` stem caches. Add a simple in-app Storage Manager showing disk usage per song (`FLAC` stems vs lightweight project JSON) with one-tap "Evict audio cache (keep tabs/chords/lyrics)" for songs a musician has finished learning.

---

## 9. Phased Roadmap and Rough Effort

Rough effort below assumes one strong full-stack/systems engineer familiar with Rust and TypeScript (plus targeted Swift/Kotlin learning time).

### Phase 0: Shared Native Audio Core (2.5 to 4 weeks)
* **Deliverables:** Extract `phaseVocoder.ts` and mixer graph into a Rust crate `toolshed-audio` (reusing `toolshed-pcm`), reading 16-bit FLAC stems through 2-second ring buffers (`4.39 MiB` target RAM). Wire native `AVAudioEngine` (iOS) and `Oboe` (Android) outputs, plus `MPNowPlayingInfoCenter` / `MediaSession` transport controls and route-change pause hooks.
* **Exit gate:** Six 16-bit FLAC stems play continuously for 30 minutes with screen locked, Bluetooth switching, speed changes (0.5x to 1.5x), pitch shifts (-12 to +12 st), and A/B loops cleanly at zero WebView audio CPU.

### Phase 1: Fully Local Offline MVP (3.5 to 5 weeks)
* **Deliverables:** Tauri 2 Mobile shell (iOS + Android), OS file picker + Share Sheet / `ACTION_SEND` audio import, OS audio decoding to stereo 44.1 kHz, host-normalized `htdemucs_6s_normcore_fp16` (`55.15 MiB`) separation pipeline (Core ML on iOS, ORT Mobile on Android, `arena_off`, chunk checkpointing), 16-bit FLAC L5 caching, and phone portrait mixer UI (`onDoubleClick` replaced with touch controls). Optional toggle for 4-stem or `3.9 s` chunk mode on 4 GB RAM devices.
* **Exit gate:** Pick a local 3-minute song on an iPhone and a mid-range Android phone, separate into 6 stems locally without crashing or hitting thermal death, cache ~70 to 110 MiB FLACs, and jam with mute/solo/speed/loop.

### Phase 2: On-Device Play-Along Parity in Rust + Basic Pitch (3.5 to 5 weeks)
* **Deliverables:** Port beat/tempo, HPCP chord detection (`chords.py`), self-similarity structural segmentation (`sections.py`), and Beta drum onset sheet (`drums.py`) to pure Rust; wire `basic-pitch-icassp2022-nmp.onnx` (`0.22 MiB`) + Rust Viterbi fretting solver (`tab.py` / `fretting.py`); adapt `tabCanvas.ts` and `drumSheet.ts` to landscape phone screens with pinch/tap scrubbing.
* **Exit gate:** Chords, sections, guitar/bass tabs, and drum sheet match desktop outputs within tolerance on a reference test song, generated locally in <15 seconds after stems finish.

### Phase 3: On-Device Lyrics, Polish, and Power-User Home Tunnel (2 to 3 weeks)
* **Deliverables:** Add Apple `SpeechAnalyzer`/`SpeechTranscriber` (iOS 26+) and `whisper.cpp` or `Moonshine v2` (Android / older iOS) for offline lyrics + timestamps, local `.lrc` and ID3 tag import, storage cleanup UI, iCloud backup exclusion, and optional Advanced "Home Server URL + Secret Key" TLS client reusing `engine/CONTRACT.md` for `bs_roformer_sw` stems.
* **Exit gate:** Offline lyrics align cleanly, home-server boost downloads `bs_roformer_sw` FLAC stems without touching desktop core code, and cold-start / library browsing stay fluid with 20+ saved songs.

### Phase 4: Public & Commercial Store Release Readiness (3 to 5 weeks + Cloud/Legal)
* **Deliverables:** Remove `htdemucs_6s` weights from the public binary; integrate MIT **Deezer Spleeter** (`5 stems`) as the clean offline baseline; stand up stateless ephemeral serverless GPU worker running **Meta SAM Audio** (or custom clean 6-stem weights) returning 16-bit FLAC stems + play-along metadata; add store-native IAP credits/subscriptions (or anonymous receipt tokens); pass App Review (5.2.3, 2.5.2) and Google Play + Android Developer Verification signing.
* **Exit gate:** Store builds pass review with zero unlicensed weights, zero `yt-dlp`, zero `LRCLIB`, verified license notices, and clean privacy/ephemeral upload handling.

**Total estimated effort:** ~**11.5 to 17 weeks** to complete Phases 0 to 3 (personal full-parity mobile app), plus ~**3 to 5 weeks** (and legal/cloud setup) for Phase 4 public store distribution.

---

## 10. What Needs a Real iPhone and Android Phone to Verify

Because all proofs in this plan ran on Windows with an RTX 4050, the following items **must** be checked on real physical hardware before committing to model defaults or App Store / Play Store timelines:

1. **Core ML GPU vs ANE profiling on iPhone (A15/A16 vs A17 Pro / A18):** Measure whether `MLComputeUnits.cpuAndGPU` outperforms `.all` on `htdemucs_6s_normcore_fp16.mlpackage` without triggering silent CPU fallbacks on `LayerNormalization` or `ScatterND`.
2. **Real iOS Jetsam ceiling (`increased-memory-limit`):** Verify actual peak memory footprint in Xcode Instruments Allocations / Jetsam logs during 7.8-second vs 3.9-second chunk inference while `WKWebView` + React + `toolshed-audio` are live, especially on 4 GB and 6 GB iPhones.
3. **iOS `BGContinuedProcessingTask` and thermal throttling:** Run three 3-minute separations back-to-back with the screen locked and measure wall time, battery drain percentage, and `ProcessInfo.thermalState` transitions.
4. **Android delegate matrix (Qualcomm QNN HTP vs Vulkan vs XNNPACK):** Measure 1-chunk and 3-minute latency, audio SNR parity, and thermal throttling on at least one Snapdragon mid-range phone and one MediaTek Dimensity / Exynos phone, checking driver crashes on `ConvTranspose` and `ScatterND`.
5. **Android 15+ Foreground Service (`mediaProcessing`) & OEM battery killers:** Verify 6-hour quota accounting, `onTimeout()` graceful checkpoint pause/resume, and Doze behavior on Samsung One UI and Pixel Stock Android.
6. **Native audio loop seam, Bluetooth latency, and route changes:** Verify sample-accurate A/B loop crossfading, AirPods / Bluetooth A2DP latency compensation (for playhead cursor / metronome sync), incoming phone-call interruption recovery, and lock-screen artwork/buttons while the WebView sleeps.
7. **Real-world 16-bit FLAC compression ratio:** Encode real separated 6-stem tracks (rock, metal, acoustic, jazz) on iOS and Android to confirm the estimated `70 to 110 MiB` per-song storage budget and seek latency over `symphonia` + `flacenc`.
8. **iOS 26+ `SpeechAnalyzer` vocal-stem accuracy:** Compare alignment quality of Apple's `SpeechTranscriber` directly on separated vocal stems vs Toolshed's desktop `whisper.cpp` / CTranslate2 baseline.
9. **WebView DPI & Canvas smoothness under Tauri 2 Mobile:** Measure scroll/scrub FPS in `tabCanvas.ts` and `drumSheet.ts` inside `WKWebView` and Android System WebView while background separation or streaming playback runs.

---

## 11. Appendix: Accounts, Cloud Storage, Trade-offs, and Open Questions

This section briefly captures cloud trade-offs for a future dedicated architecture thread, assuming the public distributable app needs a cloud GPU tier for clean commercial 6-stem separation.

### Accounts vs Anonymous Store Receipts

* **Anonymous receipt / credit token (Recommended MVP for Phase 4):** Use Apple StoreKit 2 / Google Play Billing consumable credit packs or an auto-renewing pass, verifying signed store receipts server-side to issue short-lived bearer tokens with no email, password, or OAuth login required. Users start separating songs in seconds, privacy exposure is minimal, and App Store sign-in rules ("Sign in with Apple" parity) do not trigger because no third-party account system exists.
* **Full user accounts (Email / Sign in with Apple / Google):** Only needed if you later sell cross-device library sync (iPhone + iPad + Desktop) or web-portal access. Adds GDPR/account-deletion obligations (mandatory on both stores once accounts exist), auth maintenance, and support overhead.

### Cloud Processing vs Cloud Library Storage

* **Ephemeral stateless compute (Recommended):** Upload compressed source audio (AAC/FLAC ~`5 to 30 MiB`), separate and run optional play-along extraction on serverless GPUs (`$0.002 to $0.02` compute cited for L4/A100/T4 class workers), stream 16-bit FLAC stems (`~70 to 110 MiB` estimated) back to the phone, and **delete all audio immediately on completion** (retain at most a short 1-hour retry TTL). Storage cost stays near `$0`, copyright liability for hosting users' music libraries drops close to zero, and users still own offline access forever once downloaded.
* **Persistent cloud stem library:** Storing `~90 MiB` per song across 20 songs per user equals `1.8 GB` per user (`~$0.03/month` S3/R2 storage plus egress if re-downloaded often), plus DMCA/copyright-hosting compliance headaches. Better deferred until desktop-mobile project sync becomes an explicit product goal.

### Open Questions for a Follow-Up Cloud & Product Thread

1. **Product positioning of offline vs cloud separation in Phase 4:** Should the App Store release bundle MIT Deezer Spleeter (5 stems, lower quality) free offline plus paid SAM Audio 6-stem cloud credits, or position local Spleeter strictly as a preview fallback?
2. **Minimum supported OS floor:** Should iOS lyrics target Apple `SpeechAnalyzer` (iOS 26+ only, zero bundle cost) with an on-demand `Moonshine v2` / `whisper.cpp` download for iOS 17 to 18/19/25, or standardize on one cross-platform ONNX/GGUF ASR model?
3. **Custom clean 6-stem model investment:** At what active-user or revenue threshold would spending `$15k to $50k` to license commercial clean multitracks and train a proprietary 6-stem mobile model pay back cloud GPU inference costs?
4. **Power-user home server UX:** Should desktop Toolshed add a lightweight "Pair Mobile App" QR code (local Wi-Fi HTTPS or user-supplied domain + secret key) directly in v0.5/v1.0 settings?

---

## Proof Artifacts Index

* [proof1_model_profile.py](../proofs/gemini/proof1_model_profile.py) and [proof1_results.json](../proofs/gemini/proof1_results.json) (Parameters, checkpoint sizes, FLOPs, CPU/CUDA timings, precision SNR across all 5 desktop models)
* [proof2_onnx_mobile.py](../proofs/gemini/proof2_onnx_mobile.py) and [proof2_results.json](../proofs/gemini/proof2_results.json) (ONNX opset 17 exports, op counts, CPU latencies, FP16 NaN root cause + `HTDemucsNormCore` 62.94 dB fix, pure-ORT memory probes, Basic Pitch benchmark)
* [proof3_mobile_storage.py](../proofs/gemini/proof3_mobile_storage.py) and [proof3_results.json](../proofs/gemini/proof3_results.json) (6-stem FLAC / WAV / Opus / AAC size, encode/decode speed, sample lag, aligned SNR, and playback RAM comparison)
