# ffmpeg-macos (generated)

On a Mac, `npm run tauri build` fills this folder with `scripts/build-ffmpeg-macos.sh`: an
LGPL build of `ffmpeg` and `ffprobe` for Apple Silicon, its licence and where its source is.
`tauri.macos.conf.json` ships the folder inside the app as `Resources/ffmpeg`, and the app
points the engine at it (`src/setup.rs`, `ffmpeg_for_engine`). Only this README is committed;
without the binaries (a development build) the engine uses Homebrew's FFmpeg if there is one.
Windows does not use this folder: its FFmpeg is downloaded by the first-launch setup.
