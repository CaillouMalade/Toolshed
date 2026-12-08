"""Build QuickJS-NG's `qjs` for Android, as `jniLibs/<abi>/libqjs.so`.

yt-dlp needs a JavaScript runtime for YouTube (the yt-dlp-ejs scripts). The desktop engine
ships Deno, which has no Android build; QuickJS-NG (MIT) is one of the runtimes yt-dlp-ejs
supports and builds with the NDK alone. Android only runs programs from the app's native
library folder, so the executable is packaged as a "library" (app/build.gradle.kts keeps the
native libraries extracted).

The source is a pinned release, checked against its SHA-256 before anything is compiled.
Gradle runs this before each build (`buildQuickJs`); an ABI already built is skipped.

    python build_quickjs.py --ndk <sdk>/ndk/29.0.14206865 --out ../app/src/main/jniLibs \
        --abi arm64-v8a --abi x86_64
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

VERSION = "0.18.0"
URL = f"https://github.com/quickjs-ng/quickjs/archive/refs/tags/v{VERSION}.tar.gz"
SHA256 = "28bcd89aa3683fd2a946537e5ce3f11cc46b5cbf3383c7561aaef3df5ff9f1dd"
API = 26  # the app's minSdk
SOURCES = ["dtoa.c", "libregexp.c", "libunicode.c", "quickjs.c", "quickjs-libc.c",
           "gen/repl.c", "gen/standalone.c", "qjs.c"]
TRIPLES = {"arm64-v8a": "aarch64-linux-android", "x86_64": "x86_64-linux-android"}
HERE = Path(__file__).resolve().parent


def stamp(abi: str) -> Path:
    """Which version the ABI's libqjs.so was built from (kept in the cache, not in jniLibs)."""
    return HERE / ".cache" / f"{abi}.built"


def source_archive() -> Path:
    cache = HERE / ".cache"
    cache.mkdir(exist_ok=True)
    archive = cache / f"quickjs-ng-{VERSION}.tar.gz"
    if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
        print(f"Downloading QuickJS-NG {VERSION}", file=sys.stderr)
        part = archive.with_suffix(".part")
        with urllib.request.urlopen(URL, timeout=60) as response, open(part, "wb") as out:
            shutil.copyfileobj(response, out)
        digest = hashlib.sha256(part.read_bytes()).hexdigest()
        if digest != SHA256:
            part.unlink()
            sys.exit(f"QuickJS-NG {VERSION}: checksum {digest}, expected {SHA256}")
        part.replace(archive)
    return archive


def clang(ndk: Path) -> Path:
    hosts = sorted((ndk / "toolchains" / "llvm" / "prebuilt").iterdir())
    for host in hosts:
        for name in ("clang.exe", "clang"):
            if (host / "bin" / name).exists():
                return host / "bin" / name
    sys.exit(f"No clang in {ndk}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--ndk", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="the jniLibs folder")
    parser.add_argument("--abi", action="append", required=True, choices=sorted(TRIPLES))
    args = parser.parse_args()

    def built(abi: str) -> bool:
        return (args.out / abi / "libqjs.so").exists() and stamp(abi).exists() and stamp(abi).read_text().strip() == VERSION

    todo = [abi for abi in args.abi if not built(abi)]
    if not todo:
        return
    cc = clang(args.ndk)
    with tempfile.TemporaryDirectory(prefix="quickjs-") as tmp:
        with tarfile.open(source_archive()) as tar:
            tar.extractall(tmp, filter="data")
        src = Path(tmp) / f"quickjs-{VERSION}"
        for abi in todo:
            dest = args.out / abi
            dest.mkdir(parents=True, exist_ok=True)
            print(f"Building qjs for {abi}", file=sys.stderr)
            subprocess.run([str(cc), f"--target={TRIPLES[abi]}{API}", "-O2", "-D_GNU_SOURCE", "-DQJS_BUILD_LIBC",
                            "-w", "-I.", *SOURCES, "-lm", "-ldl", "-s", "-o", str(dest / "libqjs.so")],
                           cwd=src, check=True)
            stamp(abi).write_text(VERSION + "\n")


if __name__ == "__main__":
    main()
