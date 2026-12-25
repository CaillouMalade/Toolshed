"""The engine files the Android app packages (gen/android/app/build.gradle.kts names them one by
one): everything they import is packaged too, and a tab is made from those files alone. The other
phone tests import the whole engine, so they cannot see a file missing from the app."""

from __future__ import annotations

import ast
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from music_encoder_engine.playalong import testsignals as ts
from music_encoder_engine.playalong.checks import check_tab

from .test_phone_playalong import phone_run

APP = Path(__file__).resolve().parents[2] / "app" / "src-tauri" / "gen" / "android" / "app"
ENGINE = "music_encoder_engine"

# What packaged files import only on the desktop: separation, the networks the phone runs in Rust.
DESKTOP_ONLY = {
    "music_encoder_engine/pipeline.py",
    "music_encoder_engine/playalong/vendor/chordnet.py",
    "music_encoder_engine/separation/demucs_separator.py",
    "music_encoder_engine/separation/demucs_weights.py",
    "music_encoder_engine/separation/hpss_baseline.py",
    "music_encoder_engine/separation/msst_separator.py",
    "music_encoder_engine/separation/msst_specs.py",
}


def packaged() -> dict[str, Path]:
    """Chaquopy's Python sources as the Gradle file selects them: path in the app -> file."""
    gradle = (APP / "build.gradle.kts").read_text(encoding="utf-8")
    block = re.sub(r"//[^\n]*", "", gradle[gradle.index("chaquopy {"):])
    block = block[block.index("sourceSets {"):]
    roots = [APP / "src" / "main" / "python", *(APP / d for d in re.findall(r'srcDir\("([^"]+)"\)', block))]
    patterns = re.findall(r'"([^"]+)"', re.search(r"include\(([^)]*)\)", block)[1])
    files = {}
    for pattern in patterns:
        found = {f.relative_to(root).as_posix(): f for root in roots
                 for f in root.glob(pattern + "/*" if pattern.endswith("/**") else pattern)
                 if f.is_file() and "__pycache__" not in f.parts}
        assert found, f"{pattern} names no file"
        files |= found
    return files


def engine_imports(rel: str, file: Path, src: Path) -> set[str]:
    """The engine's own files that `file` imports, at its top or inside its functions."""
    package = rel.split("/")[:-1]
    out = set()
    for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            targets = [a.name.split(".") for a in node.names]
        elif isinstance(node, ast.ImportFrom):
            base = package[: len(package) - node.level + 1] if node.level else []
            base = base + (node.module.split(".") if node.module else [])
            targets = [base, *(base + [a.name] for a in node.names)]
        else:
            continue
        for parts in targets:
            if parts[:1] != [ENGINE]:
                continue
            for depth in range(1, len(parts) + 1):  # importing a.b.c runs a and a.b too
                path = "/".join(parts[:depth])
                out |= {p for p in (f"{path}.py", f"{path}/__init__.py") if (src / p).is_file()}
    return out


def test_what_the_packaged_files_import_is_packaged():
    files = packaged()
    src = APP.parents[4] / "engine" / "src"
    imported = set().union(*(engine_imports(rel, f, src) for rel, f in files.items() if rel.endswith(".py")))
    assert imported - set(files) == DESKTOP_ONLY


# Runs in a Python of its own, on the packaged files only and without the desktop's libraries.
PHONE = """
import json, socket, sys
from pathlib import Path

class Missing:
    def find_spec(self, name, path=None, target=None):
        if name.split(".")[0] in {"librosa", "scipy", "soundfile", "pyloudnorm", "torch", "onnxruntime"}:
            raise ModuleNotFoundError(f"No module named {name!r} on the phone", name=name)
sys.meta_path.insert(0, Missing())

def refuse(*args, **kwargs):
    raise OSError("network access is disabled in the test suite")
socket.getaddrinfo = socket.create_connection = socket.socket.connect = refuse

app, cache, ask = Path(sys.argv[1]), Path(sys.argv[2]), json.loads(sys.argv[3])
sys.path.insert(0, str(app))
import numpy as np
import toolshed_android
import music_encoder_engine
assert Path(music_encoder_engine.__file__).is_relative_to(app)

toolshed_android.setup(str(cache), "")
first = json.loads(toolshed_android.analysis("tab_input", json.dumps(ask | {"out": str(cache / "windows.f32")})))
assert first["ok"] and first.get("windows"), first
# The network's answer, which the Rust core works out on the phone: one clear note a window.
from music_encoder_engine.playalong.vendor.basic_pitch import notes as bp
model = {"windows": first["windows"]}
for key, bins in (("note", 88), ("onset", 88), ("contour", 264)):
    x = np.zeros((first["windows"], bp.ANNOT_N_FRAMES, bins), "<f4")
    if key != "contour":
        x[:, 60:61 if key == "onset" else 100, 45 - 21] = 0.9
    model[key] = str(cache / f"{key}.f32")
    x.tofile(model[key])
argv = ["tab", ask["run_dir"], "--part", ask["part"]]
for _ in range(2):  # the second time over the first one's draft
    out = json.loads(toolshed_android.analysis("playalong", json.dumps(ask | {"argv": argv, "tab_model": model})))
    assert out["ok"], out
"""


@pytest.mark.parametrize("part", ["guitar", "bass"])
def test_a_tab_is_made_from_the_packaged_files_alone(part, tmp_path):
    app, cache = tmp_path / "app", tmp_path / "cache"
    for rel, file in packaged().items():
        (app / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(file, app / rel)
    cache.mkdir()
    run, args = phone_run(ts.riff_song(11, duration=6.0, part=part), tmp_path / "run")
    ask = json.dumps({**args, "run_dir": str(run), "part": part})
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "TOOLSHED_ACOUSTIC", "MUSIC_ENCODER_CACHE")}
    done = subprocess.run([sys.executable, "-c", PHONE, str(app), str(cache), ask], cwd=tmp_path, env=env,
                          capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stderr
    tab = json.loads((run / "playalong" / f"tab-{part}.json").read_text(encoding="utf-8"))
    assert check_tab(tab) == [] and {n["midi"] for n in tab["notes"]} == {45}
    assert tab["stats"].get("placement") == ("acoustic-v1" if part == "guitar" else None)
    assert not list((run / "playalong").glob("*.bak"))  # its own draft was readable
