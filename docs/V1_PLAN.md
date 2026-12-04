# Music Encoder V1 plan

Decided 2026-12-04 with Arthur. Built by T3 threads (Claude Opus 5.5, high effort).

## Goal

A desktop app (Windows first, macOS later) where you drop in an MP4 (or any audio/video file ffmpeg can read) and get:

1. A **description** of the track: duration, tempo (BPM), estimated key, loudness, which parts are present and roughly where.
2. **All the channels**: one audio file per separated part, playable in a simple mixer with per-channel volume and mute and one global playback speed.

No editing, exports beyond the stem files themselves, saved sessions, scores or tabs in V1.

## Architecture

```
app/      Tauri 2 desktop app: Rust core + TypeScript (React + Vite) UI
engine/   Python package and CLI: decode -> separate -> describe -> JSON
docs/     plan, logic justification, decisions
```

- **UI and shell: Tauri 2 (Rust + TypeScript).** Arthur suggested Rust or TypeScript; Tauri gives both: a small native binary, a Rust core for process control and file handling, and a TypeScript UI for the mixer. Electron would be heavier for no gain here.
- **ML engine: Python sidecar.** Every separation model worth using (Demucs, SCNet, BS-RoFormer) is PyTorch. Porting inference to Rust (ONNX/candle) is a later optimisation, not a V1 requirement.
- **Contract between them:** the app runs `music-encoder-engine process <input> --out <dir> --json`, reads newline-delimited JSON progress events on stdout and a final `result.json`. The contract is written in `engine/CONTRACT.md` and is the only coupling.

## Separator for V1

- **Pretrained `htdemucs_6s` (Demucs v4, MIT licence)**: 6 parts (vocals, drums, bass, guitar, piano, other), runs on the RTX 4050 (6 GB) with chunked inference, falls back to CPU.
- It sits behind a `Separator` interface so Arthur and friends' own SCNet-based model replaces it later without touching the app. That model remains the project's real goal; V1 uses a pretrained one so the app works now.
- Weights are downloaded at first run into a user cache, never committed.

## Description

Computed from the mix and the stems (librosa / numpy): duration, sample rate, BPM, key estimate with confidence, integrated loudness, and per stem: present or not (energy threshold), share of total energy, and time ranges where it is active. Rendered in the app as a short readable summary plus the numbers.

## Milestones

1. Engine: decode MP4 to WAV with ffmpeg, separate, describe, CLI + JSON contract, tests on a generated synthetic signal (no copyrighted audio in the repo).
2. App: file picker / drag-drop, progress, description panel, mixer with synced playback of all stems, volume, mute, solo, global speed.
3. Integration: app bundles or locates the engine, end-to-end run on a real local MP4 Arthur provides, Windows build.
4. Logic justification complete (`docs/justification/`).

## Rules for the build

- Never commit audio, video, model weights, secrets or personal data.
- Commit locally on the thread's branch; never push, tag, release or change the GitHub repo without Arthur's explicit yes.
- Never claim untested results; record verified state and commands in `PROJECT_LOG.md`.
