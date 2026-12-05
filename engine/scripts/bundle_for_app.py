"""Pack the engine for the desktop app's first-launch setup.

    uv run --no-project --with packaging python engine/scripts/bundle_for_app.py app/src-tauri/engine-bundle

(`npm run tauri build` runs this through `npm run engine-bundle`.) It writes, into the folder:

- `music_encoder_engine-<version>-py3-none-any.whl`: the engine's own code, built here so the
  user's machine never has to build anything;
- `project/pyproject.toml` and `project/uv.lock`: what `uv sync --frozen` installs, so every
  library comes at exactly the locked version, checked against the locked hashes;
- `manifest.json`: the wheel's name, a fingerprint of the engine (the app compares it with the
  one it installed, to offer an update), and for each platform and PyTorch build the number
  of packages and the bytes to download, computed from the wheels in uv.lock.

No audio and no weights. The sizes come from uv.lock; PyTorch's own index does not record
them, so for those wheels the script asks the server for the size (a HEAD request, nothing
is downloaded).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
import urllib.request
from pathlib import Path

from packaging.markers import Marker

ENGINE = Path(__file__).resolve().parent.parent

# The platforms the app sets itself up on, the marker environment uv.lock is evaluated with,
# and the PyTorch builds (dependency groups in pyproject.toml) offered there.
TARGETS = {
    "windows-x86_64": {
        "env": {"sys_platform": "win32", "platform_machine": "AMD64", "platform_system": "Windows",
                "os_name": "nt"},
        "wheel_platform": lambda tag: tag == "win_amd64",
        "groups": ["cuda", "cpu"],
    },
    "macos-aarch64": {
        "env": {"sys_platform": "darwin", "platform_machine": "arm64", "platform_system": "Darwin",
                "os_name": "posix"},
        "wheel_platform": lambda tag: tag.startswith("macosx_") and tag.endswith(("_arm64", "_universal2")),
        # On macOS both groups give the same PyTorch (PyPI's, CPU and Apple GPU).
        "groups": ["cpu"],
    },
}
COMMON_ENV = {"python_version": "3.12", "python_full_version": "3.12.0", "implementation_name": "cpython",
              "platform_python_implementation": "CPython", "platform_release": "", "platform_version": "",
              "implementation_version": "3.12.0"}


def run(*args: str, cwd: Path = ENGINE) -> str:
    proc = subprocess.run(args, cwd=cwd, capture_output=True, text=True, encoding="utf-8")
    if proc.returncode != 0:
        sys.exit(f"{' '.join(args)} failed:\n{proc.stderr}")
    return proc.stdout


def exported(group: str) -> list[tuple[str, str, str]]:
    """(name, version, marker) of every package `uv sync --group <group>` installs, any platform."""
    text = run("uv", "export", "--frozen", "--no-hashes", "--no-dev", "--no-default-groups",
               "--group", group, "--no-emit-project", "--no-header", "--no-annotate")
    out = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith(("#", "-")):
            continue
        spec, _, marker = line.partition(";")
        name, _, version = spec.strip().partition("==")
        out.append((name.strip(), version.strip(), marker.strip()))
    return out


def wheel_tags(filename: str) -> tuple[set[str], set[str], set[str]]:
    parts = filename[:-4].split("-")
    py, abi, plat = parts[-3], parts[-2], parts[-1]
    return set(py.split(".")), set(abi.split(".")), set(plat.split("."))


def pick_wheel(wheels: list[dict], platform_ok) -> dict | None:
    """The wheel uv would install for CPython 3.12 on the platform: a cp312 or abi3 build for it,
    else a pure-Python one."""
    best, best_rank = None, 99
    for wheel in wheels:
        name = wheel["url"].rsplit("/", 1)[-1].split("#")[0]
        py, abi, plat = wheel_tags(name)
        native = any(platform_ok(p) for p in plat)
        if not (native or "any" in plat):
            continue
        if "cp312" in py and native:
            rank = 0
        elif "abi3" in abi and native and any(re.fullmatch(r"cp3(\d+)", p) and int(p[3:]) <= 12 for p in py):
            rank = 1
        elif native and "none" in abi and any(p.startswith("py3") for p in py):
            rank = 1  # a binary shipped in a pure-Python wheel (deno)
        elif "any" in plat and ({"py3", "py2.py3"} & py or any(p.startswith("py3") for p in py)):
            rank = 2
        else:
            continue
        if rank < best_rank:
            best, best_rank = wheel, rank
    return best


def wheel_size(wheel: dict) -> int:
    if wheel.get("size"):
        return int(wheel["size"])
    request = urllib.request.Request(wheel["url"], method="HEAD", headers={"User-Agent": "music-encoder-bundle"})
    with urllib.request.urlopen(request, timeout=30) as response:
        length = response.headers.get("Content-Length")
    if not length:
        sys.exit(f"no size for {wheel['url']}")
    return int(length)


def sizes(lock: dict, target: dict, group: str) -> dict:
    by_key = {(p["name"], p["version"]): p for p in lock["package"]}
    env = {**COMMON_ENV, **target["env"], "extra": ""}
    count, total, missing = 0, 0, []
    for name, version, marker in exported(group):
        if marker and not Marker(marker).evaluate(env):
            continue
        package = by_key.get((name, version))
        wheel = pick_wheel(package.get("wheels", []), target["wheel_platform"]) if package else None
        if wheel is None:
            missing.append(f"{name}=={version}")
            continue
        count += 1
        total += wheel_size(wheel)
    if missing:
        sys.exit(f"no wheel for {', '.join(missing)} ({group}): the app's setup would have to build them")
    return {"packages": count, "download_bytes": total}


def fingerprint() -> str:
    """Changes whenever what the setup installs changes: the lock, the project, the engine code."""
    digest = hashlib.sha256()
    files = [ENGINE / "pyproject.toml", ENGINE / "uv.lock"]
    files += sorted(p for p in (ENGINE / "src").rglob("*") if p.is_file() and "__pycache__" not in p.parts)
    for path in files:
        digest.update(path.relative_to(ENGINE).as_posix().encode())
        digest.update(b"\0")
        digest.update(path.read_bytes().replace(b"\r\n", b"\n"))  # same on a Windows checkout
    return digest.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    for old in out.iterdir():  # everything but the committed README is generated
        if old.name != "README.md":
            shutil.rmtree(old) if old.is_dir() else old.unlink()

    with tempfile.TemporaryDirectory() as tmp:
        run("uv", "build", "--wheel", "--out-dir", tmp)
        wheels = list(Path(tmp).glob("*.whl"))
        if len(wheels) != 1:
            sys.exit(f"expected one wheel, got {wheels}")
        wheel = out / wheels[0].name
        shutil.copy2(wheels[0], wheel)
    (out / "project").mkdir()
    for name in ("pyproject.toml", "uv.lock"):
        shutil.copy2(ENGINE / name, out / "project" / name)

    lock = tomllib.loads((ENGINE / "uv.lock").read_text(encoding="utf-8"))
    project = tomllib.loads((ENGINE / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    manifest = {
        "schema_version": 1,
        "engine_version": project["version"],
        "requires_python": project["requires-python"],
        "wheel": wheel.name,
        "fingerprint": fingerprint(),
        "targets": {name: {group: sizes(lock, target, group) for group in target["groups"]}
                    for name, target in TARGETS.items()},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    for name, groups in manifest["targets"].items():
        for group, s in groups.items():
            print(f"{name} {group}: {s['packages']} packages, {s['download_bytes'] / 1e6:.0f} MB to download")
    print(f"engine bundle written to {out}")


if __name__ == "__main__":
    main()
