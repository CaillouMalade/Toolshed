#!/bin/sh
# Installs the engine where the desktop app looks for it, so a release build works with
# nothing to configure:
#   macOS: ~/Library/Application Support/dev.musicencoder.app/engine
#   Linux: ${XDG_DATA_HOME:-~/.local/share}/dev.musicencoder.app/engine
#
#   sh engine/scripts/install-for-app.sh [target]
#   TORCH=cpu sh engine/scripts/install-for-app.sh     # Linux without an NVIDIA card
#
# The installed app sets the engine up by itself on first launch (app/src-tauri/src/setup.rs);
# this script is for developers who build the app and want to skip that step. On macOS the cpu
# group provides PyTorch for the processor and Apple GPU.
#
# It needs uv (https://docs.astral.sh/uv/). It installs exactly the versions in uv.lock,
# without the test tools, as a copy rather than a link to this checkout. Running it again
# updates the install in place. Remove the folder to uninstall.
set -eu

case "$(uname -s)" in
  Darwin)
    if [ "$(uname -m)" != arm64 ] || [ "$(sw_vers -productVersion | cut -d. -f1)" -lt 14 ]; then
      echo "Toolshed needs macOS 14 or later on Apple Silicon." >&2
      exit 1
    fi
    TORCH=cpu
    default="$HOME/Library/Application Support/dev.musicencoder.app/engine" ;;
  *) default="${XDG_DATA_HOME:-$HOME/.local/share}/dev.musicencoder.app/engine" ;;
esac
target="${1:-$default}"

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is not installed. Get it from https://docs.astral.sh/uv/ and run this again." >&2
  exit 1
fi

engine_dir="$(cd "$(dirname "$0")/.." && pwd)"
echo "Installing the engine into $target"
(cd "$engine_dir" && UV_PROJECT_ENVIRONMENT="$target" uv sync --frozen --no-default-groups --group "${TORCH:-cuda}" --no-editable)

exe="$target/bin/music-encoder-engine"
"$exe" version --json
echo
echo "Done. The app finds the engine at $exe"
echo "(Settings shows where the engine comes from.)"
