"""[fetch ->] decode -> separate -> write stems and mix -> describe -> result.json -> chords.

`fetch` only runs when the input is a link (links/fetch.py): the audio is downloaded into a
temporary folder, decoded, and deleted as soon as it has been decoded, whatever happens next."""

from __future__ import annotations

import gc
import logging
import tempfile
import threading
import time
from pathlib import Path

import numpy as np

from . import __version__, storage
from .decode import CHANNELS, decode_to_wav, load_wav, probe
from .describe import describe, warm_up
from .errors import EngineError
from .links.urls import looks_like_link, normalize
from .progress import Reporter
from .separation import (CPU_DEFAULT_MODEL, DEFAULT_MODEL, Separator, cuda_available, default_model,
                         get_separator, mps_available, weights_downloaded)

log = logging.getLogger(__name__)
SCHEMA_VERSION = 1
MIX_NAME = "mix"  # mix.flac, or mix.wav for float WAV runs (storage.py)


def resolve_device(requested: str) -> str:
    """The device a run uses: `cpu`, `cuda` or `mps` (the Apple GPU). `auto` prefers CUDA, then
    the Apple GPU, then the processor. Asking for a device the machine lacks is an error."""
    if requested == "cpu":
        return "cpu"
    if requested == "cuda":
        if not cuda_available():
            raise EngineError("--device cuda was requested but CUDA is not available", "device", "load_model")
        return "cuda"
    if requested == "mps":
        if not mps_available():
            raise EngineError("--device mps was requested but the Apple GPU (MPS) is not available",
                              "device", "load_model")
        return "mps"
    if cuda_available():
        return "cuda"
    return "mps" if mps_available() else "cpu"


def _release_gpu() -> None:
    """Give back GPU memory no longer referenced (after a model left the GPU or was dropped)."""
    import torch

    gc.collect()
    torch.cuda.empty_cache()  # does nothing when CUDA was never used
    if mps_available():
        try:
            torch.mps.empty_cache()
        except Exception:  # an older build without it: the memory is freed with the process
            pass


def _apple_gpu_failed(exc: BaseException, device: str, requested: str) -> bool:
    """True when an `auto` run on the Apple GPU hit an error worth retrying on the CPU: an
    operation MPS does not support, or its memory running out. Those are RuntimeError or
    NotImplementedError; CUDA's out-of-memory error is handled separately."""
    return device == "mps" and requested == "auto" and isinstance(exc, (RuntimeError, NotImplementedError))


def _cpu_fallback(separator: Separator, defaulted: bool, reporter: Reporter, stage: str,
                  reason: str = "GPU ran out of memory") -> Separator:
    """After a CUDA out-of-memory error (or an Apple GPU failure) in auto mode: a separator
    loaded on the CPU.

    It is the same model, unless the engine chose the model itself (`--model` absent,
    `defaulted`): then it is the CPU default, exactly as on a machine without CUDA, because
    the GPU default is several times slower than real time on a processor. A download or a
    load during the retry is reported under `stage`, so the stream never goes back a stage.
    """
    log.warning("%s, retrying on CPU", reason)
    message = f"{reason}, retrying on CPU (slower)"
    if defaulted and separator.name != CPU_DEFAULT_MODEL:
        candidate = get_separator(CPU_DEFAULT_MODEL)
        if (candidate.sample_rate, candidate.channels) == (separator.sample_rate, separator.channels):
            message = (f"{reason}, retrying on CPU with {candidate.name} "
                       f"({separator.name} is very slow on a processor)")
            separator = candidate
    reporter.update(stage, 0.0, message)
    separator.on_download = lambda fraction, text: reporter.update(stage, 0.0, text)
    separator.load("cpu")
    return separator


def _separate(separator: Separator, mix, device: str, requested: str, reporter: Reporter,
              defaulted: bool = False):
    """Run separation; in auto mode a CUDA out-of-memory error retries on the CPU.
    Returns (stems, device used, separator used)."""
    import torch

    def attempt(sep: Separator, dev: str):
        reporter.update("separate", 0.0, f"Separating on {dev}")
        return sep.separate(mix, lambda fraction, message: reporter.update(
            "separate", fraction, f"Separating ({dev}): {message}"))

    reason = "GPU ran out of memory"
    try:
        return attempt(separator, device), device, separator
    except torch.cuda.OutOfMemoryError:
        if requested != "auto" or device == "cpu":
            raise EngineError("GPU ran out of memory during separation", "separation", "separate") from None
    except (RuntimeError, NotImplementedError) as exc:
        if not _apple_gpu_failed(exc, device, requested):
            raise
        log.warning("separation on the Apple GPU failed: %s", exc)
        reason = "The Apple GPU could not run this model"
    # The retry runs outside the `except` block: inside it, the traceback would keep the failed
    # attempt's GPU tensors and its full-length output alive for the whole CPU run.
    separator = _cpu_fallback(separator, defaulted, reporter, "separate", reason)
    _release_gpu()
    return attempt(separator, "cpu"), "cpu", separator


def process(input_ref: Path | str, out_dir: Path, requested_device: str, model: str | None,
            reporter: Reporter, fetcher=None) -> Path:
    """`input_ref` is a file path or a link (see links/). `model=None` means "the default for
    this device" (see `separation.default_model`). `fetcher` replaces links.fetch.fetch in tests."""
    t_start = time.perf_counter()
    timings: dict[str, float] = {}
    is_link = isinstance(input_ref, str) and looks_like_link(input_ref)
    link_url = normalize(input_ref) if is_link else None
    input_path = None if is_link else Path(input_ref).resolve()
    out_dir = out_dir.resolve()
    stems_dir = out_dir / "stems"
    try:
        stems_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise EngineError(f"cannot create output directory: {exc}", "io", "start") from exc
    reporter.update("start", 0.0, f"Processing {link_url if is_link else input_path.name}")

    defaulted = model is None
    if defaulted:
        model = default_model(requested_device)
        if model != DEFAULT_MODEL:
            log.warning("no CUDA device for this run: using %s instead of %s", model, DEFAULT_MODEL)
            if requested_device in ("auto", "mps") and mps_available():
                reporter.update("start", 0.0, f"No CUDA graphics card: using {model} on the Apple GPU "
                                              f"(the fast model for machines without CUDA)")
            else:
                reporter.update("start", 0.0, f"No CUDA graphics card for this run: using {model}, "
                                              f"because {DEFAULT_MODEL} is very slow on a processor")
    separator = get_separator(model)

    # 0. fetch (links only) and 1. decode. The fetched file lives in its own temporary folder,
    # removed when decoding is over, on success or failure: only the stems are kept.
    link = None
    with tempfile.TemporaryDirectory(prefix="music-encoder-fetch-", ignore_cleanup_errors=True) as fetch_dir:
        if is_link:
            t = time.perf_counter()
            if fetcher is None:
                from .links.fetch import fetch as fetcher
            input_path, link = fetcher(link_url, Path(fetch_dir),
                                       lambda fraction, message: reporter.update("fetch", fraction, message))
            timings["fetch_s"] = time.perf_counter() - t
        # Load the analysis libraries in the background while decoding and separation run, so the
        # describe stage does not pay their start-up cost (see describe.warm_up). Only after the
        # fetch: importing them (numba) calls colorama.init(), which swaps sys.stdout and
        # sys.stderr, and yt-dlp fails with a KeyError if that happens while it starts up.
        warm = threading.Thread(target=warm_up, name="describe-warm-up", daemon=True)
        warm.start()
        t = time.perf_counter()
        reporter.update("decode", 0.0, "Reading input with ffmpeg")
        info = probe(input_path)
        # Separating again from the original an earlier run kept: that file is stored at the
        # earlier run's gain (storage.py), which is undone here, and it is shared, not copied.
        kept = None if is_link else storage.kept_original_of(input_path)
        with tempfile.TemporaryDirectory(prefix="music-encoder-") as tmp:
            wav_path = Path(tmp) / "mix.wav"
            decode_to_wav(input_path, wav_path, separator.sample_rate, CHANNELS, info.channels)
            mix, sr = load_wav(wav_path)
        if kept is not None and storage.mix_gain(kept[1]) != 1.0:
            mix *= np.float32(1.0 / storage.mix_gain(kept[1]))
    if mix.shape[1] == 0:
        raise EngineError("the input's audio stream is empty", "decode", "decode")
    duration = mix.shape[1] / sr
    timings["decode_s"] = time.perf_counter() - t
    reporter.update("decode", 1.0, f"Decoded {duration:.1f} s of audio", duration_s=round(duration, 2))

    # 2. load model
    import torch

    t = time.perf_counter()
    # Whether this run downloads the weights first: its load time is then mostly the download,
    # which the app's estimates must not learn as the time a load takes.
    first_download = weights_downloaded(separator.name) is False
    device = resolve_device(requested_device) if separator.uses_accelerator else "cpu"
    reporter.update("load_model", 0.0, f"Loading {separator.name} on {device}")
    # A first-run download moves the bar through the first 90 % of this stage.
    separator.on_download = lambda fraction, message: reporter.update("load_model", 0.9 * fraction, message)
    fallback_reason = None
    try:
        separator.load(device)
    except torch.cuda.OutOfMemoryError:
        if requested_device != "auto" or device == "cpu":
            raise EngineError("GPU ran out of memory while loading the model", "device", "load_model") from None
        fallback_reason = "GPU ran out of memory"
    except (RuntimeError, NotImplementedError) as exc:
        if not _apple_gpu_failed(exc, device, requested_device):
            raise
        log.warning("loading on the Apple GPU failed: %s", exc)
        fallback_reason = "The Apple GPU could not load this model"
    if fallback_reason:  # outside the `except` block, see _separate
        separator = _cpu_fallback(separator, defaulted, reporter, "load_model", fallback_reason)
        device = "cpu"
        _release_gpu()
    timings["load_model_s"] = time.perf_counter() - t
    reporter.update("load_model", 1.0, f"{separator.name} ready")

    # 3. separate
    t = time.perf_counter()
    try:
        stems, device, separator = _separate(separator, mix, device, requested_device, reporter, defaulted)
    except EngineError:
        raise
    except Exception as exc:
        raise EngineError(f"separation failed: {exc}", "separation", "separate") from exc
    # A NaN or infinity (possible in half precision) would make every level below meaningless
    # and result.json invalid JSON, so it is an error here, before anything is written.
    broken = [name for name in separator.sources if not np.isfinite(stems[name]).all()]
    if broken:
        raise EngineError("the separator produced invalid audio (not-a-number samples) in: "
                          + ", ".join(broken), "separation", "separate")
    timings["separate_s"] = time.perf_counter() - t
    reporter.update("separate", 1.0, "Separation finished")

    # 4. write stems, and the original next to them (storage.py: 16-bit FLAC at one gain for
    # the whole run, or 32-bit float WAV). The app plays the original to compare a part with the
    # track, and `rework` separates it again without fetching or decoding anything.
    t = time.perf_counter()
    fmt = storage.new_run_format()
    ext = storage.suffix(fmt)
    mix_file = MIX_NAME + ext
    # An original shared with the run it came from keeps its own gain; nothing else is written.
    share = (kept is not None and fmt == storage.FLAC and input_path.suffix.lower() == ext
             and storage.run_format(kept[1]) == fmt and info.sample_rate == sr and info.channels == CHANNELS)
    gain = storage.gain_for(mix, *(stems[name] for name in separator.sources)) if fmt == storage.FLAC else 1.0
    done = [0]
    total_files = len(separator.sources) + 1

    def wrote(path: Path) -> None:
        done[0] += 1
        rel = path.relative_to(out_dir).as_posix()
        reporter.update("write", min(done[0] / total_files, 0.99), f"Wrote {rel}")

    jobs = [(stems_dir / f"{name}{ext}", stems[name]) for name in separator.sources]
    if not share:
        jobs.append((out_dir / mix_file, mix))
    try:
        clipped = storage.write_parts(jobs, sr, fmt, gain, on_done=wrote)
    except Exception as exc:
        raise EngineError(f"could not write the parts: {exc}", "io", "write") from exc
    mix_info: dict = {"path": mix_file}
    if share:
        try:
            how = storage.link_or_copy(input_path, out_dir / mix_file)
        except OSError as exc:
            raise EngineError(f"could not write {mix_file}: {exc}", "io", "write") from exc
        mix_info["gain"] = storage.mix_gain(kept[1])
        mix_info["shared_with"] = kept[0].name
        log.info("original %s from %s (%s)", how, kept[0].name, mix_file)
    if clipped:
        log.warning("%d samples clipped while writing the parts", clipped)
    reporter.update("write", 1.0, f"Wrote {mix_file}")
    timings["write_s"] = time.perf_counter() - t

    # 5. describe
    t = time.perf_counter()
    reporter.update("describe", 0.0, "Measuring tempo, key, loudness and parts")
    warm.join()
    description, activity = describe(mix, sr, {name: stems[name] for name in separator.sources})
    timings["describe_s"] = time.perf_counter() - t
    reporter.update("describe", 0.7, "Description ready")

    timings["total_s"] = time.perf_counter() - t_start
    for stem in activity:
        stem["path"] = f"stems/{stem['name']}{ext}"
    result = {
        "schema_version": SCHEMA_VERSION,
        "engine": {"name": "music-encoder-engine", "version": __version__},
        "input": {
            "path": link_url if is_link else str(input_path),
            "container": info.container,
            "audio_codec": info.audio_codec,
            "original_sample_rate": info.sample_rate,
            "original_channels": info.channels,
            **({"tags": info.tags} if not is_link and info.tags else {}),
            **({"link": link} if link else {}),
        },
        "audio": {"sample_rate": sr, "channels": int(mix.shape[0]),
                  "sample_format": "int16" if fmt == storage.FLAC else "float32",
                  "duration_s": round(duration, 2), "num_samples": int(mix.shape[1])},
        "mix": mix_info,
        "separator": {"name": separator.name, "device": device, **separator.info(),
                      "sources": separator.sources, "first_download": first_download,
                      **({"stem_gain": gain, "format": fmt} if fmt == storage.FLAC else {})},
        "stems": [{k: s[k] for k in ("name", "path", "present", "energy_share", "rms_dbfs",
                                     "active_seconds", "active_ranges")} for s in activity],
        "description": description,
        "timings": {k: round(v, 2) for k, v in timings.items()},
        "resources": {"peak_vram_mb": round(separator.peak_memory_mb(), 1)
                      if device.startswith("cuda") and separator.peak_memory_mb() else None},
    }
    result_path = out_dir / "result.json"
    # Analysis reads the manifest. Publish both snapshots atomically.
    from .rework import _write_result

    _write_result(out_dir, result)

    # 6. the chords, so they are there when the track opens (v0.4); never fails the run
    reporter.update("describe", 0.75, "Finding the chords")
    precompute_chords(out_dir)
    result["timings"]["total_s"] = round(time.perf_counter() - t_start, 2)
    _write_result(out_dir, result)
    reporter.update("describe", 1.0, "Description ready")
    return result_path


def precompute_chords(run_dir: Path) -> float | None:
    """`chords` on the finished run, the way the app would ask for it later, so the play-along
    chords (and the beats tab and drums use) are ready when the track opens. Any failure is
    logged and ignored: the user can still ask for them. Returns the seconds it took, or None."""
    import io

    t = time.perf_counter()
    try:
        from .playalong.chords import run_chords
        from .playalong.common import make_reporter

        run_chords(run_dir, make_reporter(io.StringIO(), True))
    except Exception as exc:  # noqa: BLE001 - a bonus, never a reason for the run to fail
        log.warning("chords not found ahead of time: %s", exc)
        return None
    return time.perf_counter() - t
