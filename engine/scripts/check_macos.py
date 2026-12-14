"""Cross-resolve exactly the frozen runtime dependencies selected by first launch."""
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
minimum = json.loads((ROOT / "app/src-tauri/tauri.macos.conf.json").read_text())["bundle"]["macOS"]["minimumSystemVersion"]
assert minimum == "14.0"
assert "major >= 14" in (ROOT / "app/src-tauri/src/setup.rs").read_text(encoding="utf8")
assert "-lt 14" in (ROOT / "engine/scripts/install-for-app.sh").read_text(encoding="utf8")
assert f"MIN_MACOS={minimum}" in (ROOT / "app/scripts/build-ffmpeg-macos.sh").read_text(encoding="utf8")
assert os.environ.get("MACOSX_DEPLOYMENT_TARGET", minimum) == minimum
subprocess.run(["uv", "sync", "--frozen", "--dry-run", "--no-install-project", "--no-default-groups",
                "--group", "cpu", "--python", "3.12", "--python-platform", "aarch64-apple-darwin"],
               cwd=ROOT / "engine", env=dict(os.environ, MACOSX_DEPLOYMENT_TARGET=minimum), check=True)
