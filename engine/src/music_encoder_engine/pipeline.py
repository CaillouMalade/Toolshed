"""decode -> separate -> write stems -> describe -> result.json."""

from __future__ import annotations

import json
import logging
import tempfile
import threading
import time
from pathlib import Path

from . import __version__
from .decode import CHANNELS, decode_to_wav, load_wav, probe, write_wav
from .describe import describe, warm_up
from .errors import EngineError
from .progress import Reporter
from .separation import DEFAULT_MODEL, Separator, default_model, get_separator

log = logging.getLogger(__name__)
SCHEMA_VERSION = 1


def resolve_device(requested: str) -> str:
    import torch

    if requested == "cpu":
        return "cpu"
    if requested == "cuda":
        if not torch.cuda.is_available():
            raise EngineError("--device cuda was requested but CUDA is not available", "device", "load_model")
        return "cuda"
    return "cuda" if torch.cuda.is_available() else "cpu"


def _separate(separator: Separator, mix, device: str, requested: str, reporter: Reporter):
    """Run separation; in auto mode a CUDA out-of-memory error retries on the CPU."""
    import torch

    def progress(fraction: float, message: str) -> None:
        reporter.update("separate", fraction, f"Separating ({device}): {message}")

    reporter.update("separate", 0.0, f"Separating on {device}")
    try:
        return separator.separate(mix, progress), device
    except torch.cuda.OutOfMemoryError:
        if requested != "auto" or device == "cpu":
            raise EngineError("GPU ran out of memory during separation", "separation", "separate")
        log.warning("CUDA out of memory, retrying on CPU")
        torch.cuda.empty_cache()
        reporter.update("separate", 0.0, "GPU ran out of memory, retrying on CPU (slower)")
        separator.load("cpu")
        return separator.separate(mix, progress), "cpu"


def process(input_path: Path, out_dir: Path, requested_device: str, model: str | None,
            reporter: Reporter) -> Path:
    """`model=None` means "the default for this device" (see `separation.default_model`)."""
    t_start = time.perf_counter()
    timings: dict[str, float] = {}
    input_path = input_path.resolve()
    out_dir = out_dir.resolve()
    stems_dir = out_dir / "stems"
    try:
        stems_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise EngineError(f"cannot create output directory: {exc}", "io", "start") from exc
    reporter.update("start", 0.0, f"Processing {input_path.name}")

    # Load the analysis libraries in the background while decoding and separation run, so the
    # describe stage does not pay their start-up cost (see describe.warm_up).
    warm = threading.Thread(target=warm_up, name="describe-warm-up", daemon=True)
    warm.start()

    if model is None:
        model = default_model(requested_device)
        if model != DEFAULT_MODEL:
            log.warning("no CUDA device for this run: using %s instead of %s", model, DEFAULT_MODEL)
            reporter.update("start", 0.0, f"No CUDA graphics card for this run: using {model}, "
                                          f"because {DEFAULT_MODEL} is very slow on a processor")
    separator = get_separator(model)

    # 1. decode
    t = time.perf_counter()
    reporter.update("decode", 0.0, "Reading input with ffmpeg")
    info = probe(input_path)
    with tempfile.TemporaryDirectory(prefix="music-encoder-") as tmp:
        wav_path = Path(tmp) / "mix.wav"
        decode_to_wav(input_path, wav_path, separator.sample_rate, CHANNELS, info.channels)
        mix, sr = load_wav(wav_path)
    if mix.shape[1] == 0:
        raise EngineError("the input's audio stream is empty", "decode", "decode")
    duration = mix.shape[1] / sr
    timings["decode_s"] = time.perf_counter() - t
    reporter.update("decode", 1.0, f"Decoded {duration:.1f} s of audio")

    # 2. load model
    t = time.perf_counter()
    device = resolve_device(requested_device) if separator.uses_accelerator else "cpu"
    reporter.update("load_model", 0.0, f"Loading {separator.name} on {device}")
    # A first-run download moves the bar through the first 90 % of this stage.
    separator.on_download = lambda fraction, message: reporter.update("load_model", 0.9 * fraction, message)
    separator.load(device)
    timings["load_model_s"] = time.perf_counter() - t
    reporter.update("load_model", 1.0, f"{separator.name} ready")

    # 3. separate
    t = time.perf_counter()
    try:
        stems, device = _separate(separator, mix, device, requested_device, reporter)
    except EngineError:
        raise
    except Exception as exc:
        raise EngineError(f"separation failed: {exc}", "separation", "separate") from exc
    timings["separate_s"] = time.perf_counter() - t
    reporter.update("separate", 1.0, "Separation finished")

    # 4. write stems
    t = time.perf_counter()
    for i, name in enumerate(separator.sources):
        try:
            write_wav(stems_dir / f"{name}.wav", stems[name], sr)
        except Exception as exc:
            raise EngineError(f"could not write stem {name}: {exc}", "io", "write") from exc
        reporter.update("write", (i + 1) / len(separator.sources), f"Wrote stems/{name}.wav")
    timings["write_s"] = time.perf_counter() - t

    # 5. describe
    t = time.perf_counter()
    reporter.update("describe", 0.0, "Measuring tempo, key, loudness and parts")
    warm.join()
    description, activity = describe(mix, sr, {name: stems[name] for name in separator.sources})
    timings["describe_s"] = time.perf_counter() - t
    reporter.update("describe", 1.0, "Description ready")

    timings["total_s"] = time.perf_counter() - t_start
    for stem in activity:
        stem["path"] = f"stems/{stem['name']}.wav"
    result = {
        "schema_version": SCHEMA_VERSION,
        "engine": {"name": "music-encoder-engine", "version": __version__},
        "input": {
            "path": str(input_path),
            "container": info.container,
            "audio_codec": info.audio_codec,
            "original_sample_rate": info.sample_rate,
            "original_channels": info.channels,
        },
        "audio": {"sample_rate": sr, "channels": int(mix.shape[0]), "sample_format": "float32",
                  "duration_s": round(duration, 2), "num_samples": int(mix.shape[1])},
        "separator": {"name": separator.name, "device": device, **separator.info(),
                      "sources": separator.sources},
        "stems": [{k: s[k] for k in ("name", "path", "present", "energy_share", "rms_dbfs",
                                     "active_seconds", "active_ranges")} for s in activity],
        "description": description,
        "timings": {k: round(v, 2) for k, v in timings.items()},
        "resources": {"peak_vram_mb": round(separator.peak_memory_mb(), 1)
                      if device.startswith("cuda") and separator.peak_memory_mb() else None},
    }
    result_path = out_dir / "result.json"
    try:
        result_path.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    except OSError as exc:
        raise EngineError(f"could not write result.json: {exc}", "io", "describe") from exc
    return result_path
