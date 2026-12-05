#!/bin/sh
# Build the FFmpeg that the macOS app carries (Apple Silicon), LGPL only.
#
#     sh scripts/build-ffmpeg-macos.sh [out-dir]     (default: src-tauri/ffmpeg-macos)
#
# Why build it: no upstream project publishes an LGPL ffmpeg for arm64 macOS, and Homebrew's
# is GPL and depends on dozens of Homebrew libraries. This builds ffmpeg and ffprobe from the
# signed FFmpeg 9.1 release (the same version as the Windows download), with no external
# library and none of FFmpeg's optional GPL parts, so the result is LGPL-2.1-or-later and
# runs on any Apple Silicon Mac with macOS 12 or later. The engine only decodes audio (and
# yt-dlp remuxes downloads), so encoders are limited to PCM and FLAC; every decoder, demuxer
# and muxer stays in.
#
# `tauri.macos.conf.json` runs this before every macOS build; it does nothing when the folder
# already holds this exact version. Only the folder's README is committed. See THIRD_PARTY_NOTICES.md.
set -eu

VERSION=9.1
# sha256 of https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz, whose PGP signature checked good
# against the FFmpeg release signing key FCF9 86EA 15E6 E293 A564 4F10 B432 2F04 D676 58D8.
SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
URL="https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz"
MIN_MACOS=12.0

OUT=${1:-src-tauri/ffmpeg-macos}
STAMP="ffmpeg $VERSION $SHA256 lgpl-audio-1"

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo "build-ffmpeg-macos.sh builds on an Apple Silicon Mac only." >&2
  exit 1
fi
if [ -x "$OUT/ffmpeg" ] && [ -x "$OUT/ffprobe" ] && [ "$(cat "$OUT/PINNED.txt" 2>/dev/null || true)" = "$STAMP" ]; then
  echo "FFmpeg $VERSION already built in $OUT"
  exit 0
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
echo "Downloading FFmpeg $VERSION source"
curl -fsSL --retry 3 -o "$WORK/ffmpeg.tar.xz" "$URL"
echo "$SHA256  $WORK/ffmpeg.tar.xz" | shasum -a 256 -c -
tar -xJf "$WORK/ffmpeg.tar.xz" -C "$WORK"
SRC="$WORK/ffmpeg-$VERSION"

(
  cd "$SRC"
  # --disable-autodetect: link nothing found on the build machine (Homebrew libraries, or
  # GPL ones); zlib and bzip2 come with macOS and are enabled by name.
  ./configure \
    --prefix="$WORK/prefix" \
    --arch=arm64 \
    --cc=clang \
    --extra-cflags="-mmacosx-version-min=$MIN_MACOS" \
    --extra-ldflags="-mmacosx-version-min=$MIN_MACOS" \
    --disable-autodetect --enable-zlib --enable-bzlib \
    --disable-gpl --disable-nonfree \
    --enable-static --disable-shared \
    --disable-ffplay --disable-doc --disable-debug \
    --disable-network --disable-avdevice --disable-indevs --disable-outdevs \
    --disable-encoders --enable-encoder='pcm_*,flac'
  make -j"$(sysctl -n hw.ncpu)"
)

# The licence must say LGPL: stop if configure ever picked a GPL or non-free part.
if ! "$SRC/ffmpeg" -hide_banner -L 2>&1 | grep -q "version 2.1 of the License"; then  # the LGPL 2.1+ wording (fftools/opt_common.c)
  echo "The built ffmpeg is not LGPL:" >&2
  "$SRC/ffmpeg" -hide_banner -L >&2 || true
  exit 1
fi
# Only macOS's own libraries may be linked.
if otool -L "$SRC/ffmpeg" "$SRC/ffprobe" | tail -n +2 | grep -v ':$' | grep -v -e '/usr/lib/' -e '/System/Library/'; then
  echo "ffmpeg links a library outside macOS (above)." >&2
  exit 1
fi

mkdir -p "$OUT"
rm -f "$OUT/ffmpeg" "$OUT/ffprobe" "$OUT/LICENSE.txt" "$OUT/SOURCE.txt" "$OUT/PINNED.txt"  # the README stays
cp "$SRC/ffmpeg" "$SRC/ffprobe" "$OUT/"
strip -x "$OUT/ffmpeg" "$OUT/ffprobe"
# Apple Silicon runs only signed code: re-sign ad hoc after strip (the app is unsigned too).
codesign --force --sign - "$OUT/ffmpeg" "$OUT/ffprobe"
cp "$SRC/COPYING.LGPLv2.1" "$OUT/LICENSE.txt"
cat > "$OUT/SOURCE.txt" <<NOTE
FFmpeg $VERSION, built by app/scripts/build-ffmpeg-macos.sh from
$URL
(sha256 $SHA256), licensed under the GNU LGPL version 2.1 or later (LICENSE.txt).
The source is at that address and in https://git.ffmpeg.org/ffmpeg.git (tag n$VERSION);
the build script, with every configure option, is in this app's source repository.
Configuration: $("$SRC/ffmpeg" -hide_banner -buildconf 2>&1 | tr -s ' \n' ' ')
NOTE
echo "$STAMP" > "$OUT/PINNED.txt"
ls -l "$OUT"
