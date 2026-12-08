# Proof results (fable take), 2026-12-08

All runs on the development laptop: Windows 11, Ryzen 9 8945HS, **CPU only** (the phone baseline is a
CPU, so no proof used the RTX 4050). Environment: the engine's locked `cpu` group in a scratch
virtual environment outside the repository (torch 2.14.1+cpu, onnxruntime 1.32.0, onnx 1.23.2), plus
`onnx`, `onnxscript`, `onnxconverter-common` and `psutil`. Audio is generated (`synth.band_mix`), never
a recording. Exported models were written to the system temp folder, not the repository.

**Contention warning.** Two other agents were working on the same machine at the same time. The same
30 s HT Demucs 6 run took between 15 s and 19.8 s across my runs, so read every timing as "within
about 30 %", not to the decimal.

Commands are run from `engine/` with that environment's Python.

## p1: HT Demucs 6 in PyTorch on the CPU, by thread count

`python ../docs/mobile/proofs/fable/p1_htdemucs_cpu.py <threads>` (one 7.8 s window, best of 3 warm runs)

| threads | seconds per 7.8 s window | 3-minute song, extrapolated (x31 windows) | peak memory |
|---|---|---|---|
| 1 | 5.34 | 165 s | 986 MB |
| 2 | 3.80 | 118 s | 983 MB |
| 4 | 2.96 | 92 s | 1,051 MB |
| 8 | 1.88 | 58 s | 1,085 MB |

Model facts from the same run: 27.41 million parameters, 104.6 MB as fp32, 52.3 MB as fp16.

`python ../docs/mobile/proofs/fable/p1_htdemucs_cpu.py 4 full` (a whole generated 3:00 song, measured, not extrapolated):
90.0 s, 2.0x real time, peak memory 1,660 MB.

## p2: export to ONNX with the STFT outside the graph

`python ../docs/mobile/proofs/fable/p2_export_onnx.py <scratch>/models`

- The legacy exporter (`dynamo=False`, opset 17) worked in 5.3 s. The new exporter (`dynamo=True`)
  failed here with a `UnicodeEncodeError` while printing its own report on a Windows console; that is a
  console problem, not evidence the model cannot go through it. Not retried.
- File: 109.3 MB, 3,256 nodes, 39 operator types, all ordinary real-valued ones (Conv, ConvTranspose,
  MatMul, Gemm, LayerNormalization, InstanceNormalization, Softmax, Erf, Sin, Cos, ...). No STFT, no
  complex tensors.
- Stems from ONNX Runtime against the original PyTorch model on the same window: largest
  difference 1.9e-5, SNR 96.4 dB. The split itself (host STFT, graph, host inverse STFT) is exact in
  PyTorch.
- Inputs: `mag` (1, 4, 2048, 336) and `mix` (1, 2, 343980). The window length is fixed at 7.8 s.

## p3: the exported graph in ONNX Runtime (CPU provider)

`python ../docs/mobile/proofs/fable/p3_onnx_runtime.py <scratch>/models`

| threads | seconds per 7.8 s window | times real time | 3-minute song, extrapolated |
|---|---|---|---|
| 1 | 3.95 | 1.98x | 122 s |
| 2 | 2.63 | 2.97x | 82 s |
| 4 | 1.89 | 4.12x | 59 s |
| 8 | 1.48 | 5.26x | 46 s |

Session load 0.7 to 0.9 s. Host STFT 6 ms and inverse STFT 51 ms per window (PyTorch, CPU).

| weights | file | stems against fp32 (generated audio) | seconds per window, 4 threads |
|---|---|---|---|
| fp32 | 109.3 MB | reference | 1.89 |
| int8, transformer only (MatMul and Gemm) | 61.4 MB | 42.4 dB | 1.63 |
| int8, everything (dynamic) | 38.7 MB | 13.7 dB (broken) | 11.15 (6x slower) |
| fp16 (`onnxconverter-common`, fp32 inputs and outputs kept) | not produced | n/a | n/a |

The fp16 conversion wrote a file ONNX Runtime refused to load (a type mismatch on a `Cast` node).
It was not debugged; fp16 on a phone is normally done by the target's own converter (Core ML and
LiteRT both convert to fp16 themselves), so this failure only says this one tool needs help.

The "dB against fp32" column is not a separation-quality score. Nobody has measured SDR on music for
any quantised variant.

## p4: a whole 3-minute song through ONNX Runtime, with memory

`python ../docs/mobile/proofs/fable/p4_full_song_onnx.py <scratch>/models 4 <arena> [model_file]`

| model | memory arena | time for 3:00 | peak process memory |
|---|---|---|---|
| fp32 | on (the default) | 64.5 s | 5,678 MB |
| fp32 | off | 79.1 s | 3,335 MB |
| int8 transformer only | off | 75.5 s | 3,305 MB |
| PyTorch, for comparison (p1 full) | n/a | 90.0 s | 1,660 MB |

Of each figure, 424 MB is the song itself held in memory (the mix and six stems as float32), and about
105 MB is the PyTorch copy of the model the script keeps for its STFT helper. A phone build would
write stems to disk window by window and would not carry PyTorch.

## p5: SCNet XL on the CPU

`python ../docs/mobile/proofs/fable/p5_other_models_cpu.py 4`

| model | 30 s of audio, 4 threads | 3-minute song, extrapolated (x6) | peak memory |
|---|---|---|---|
| `scnet_xl_ihf` (53.5 M parameters, 4 parts, 11 s windows at 50 % overlap) | 222.2 s | about 1,330 s (22 min) | 1,880 MB |
| `htdemucs_6s` (same script, same moment) | 19.8 s | about 119 s | 1,093 MB |

## Not measured

- Anything on a phone, a phone GPU or a phone NPU.
- Separation quality (SDR on music) of the ONNX, int8 or fp16 variants.
- The base (small) SCNet, Open-Unmix and Spleeter: their weights were not on this machine.
- BS-RoFormer SW export or CPU timing beyond what the README already records (777 s for 2:57).
