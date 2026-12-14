"""Device handling in the pipeline, with a fake separator (no model, no GPU needed)."""

import io
import json

import numpy as np
import pytest
import torch

from music_encoder_engine import pipeline, synth
from music_encoder_engine.contract import check_events, check_result
from music_encoder_engine.errors import EngineError
from music_encoder_engine.progress import Reporter
from music_encoder_engine.separation.base import Separator

from .conftest import needs_ffmpeg


class OomOnCuda(Separator):
    """Raises CUDA out-of-memory when loaded on cuda, splits the mix in two halves on cpu.
    With `at_load`, the error comes while loading the model instead of while separating."""

    def __init__(self, name="fake", at_load=False):
        self.name = name
        self.at_load = at_load
        self.devices = []

    @property
    def sources(self):
        return ["a", "b"]

    @property
    def sample_rate(self):
        return 44100

    def load(self, device):
        self.devices.append(device)
        if self.at_load and device == "cuda":
            raise torch.cuda.OutOfMemoryError("CUDA out of memory (simulated)")

    def separate(self, mix, progress=None):
        if self.devices[-1] == "cuda":
            raise torch.cuda.OutOfMemoryError("CUDA out of memory (simulated)")
        if progress:
            progress(1.0, "chunk 1/1")
        return {"a": mix / 2, "b": mix / 2}


DONE = json.dumps({"event": "done", "stage": "done", "percent": 100, "message": "", "result_path": "x"})


def events(stream):
    return [json.loads(line) for line in stream.getvalue().splitlines()]


def test_auto_mode_retries_on_cpu_after_oom():
    sep, out = OomOnCuda(), io.StringIO()
    sep.load("cuda")
    mix = np.ones((2, 100), np.float32)
    stems, device, used = pipeline._separate(sep, mix, "cuda", "auto", Reporter(out, json_mode=True))
    assert device == "cpu" and used is sep and sep.devices == ["cuda", "cpu"]
    np.testing.assert_allclose(stems["a"] + stems["b"], mix)
    messages = [e["message"] for e in events(out)]
    assert any("retrying on CPU" in m for m in messages)
    assert messages[-1] == "Separating (cpu): chunk 1/1", "progress names the device really used"
    assert check_events([json.dumps(e) for e in events(out)] + [DONE]) == []


def test_out_of_memory_with_the_default_model_retries_with_the_cpu_default(monkeypatch):
    """`--model` absent: the CPU retry uses the CPU default, as on a machine without CUDA.
    A model named by the user is kept (previous test)."""
    cpu_model = OomOnCuda("htdemucs_6s")
    monkeypatch.setattr(pipeline, "get_separator", lambda name: {"htdemucs_6s": cpu_model}[name])
    gpu_model, out = OomOnCuda("bs_roformer_sw"), io.StringIO()
    gpu_model.load("cuda")
    mix = np.ones((2, 100), np.float32)
    stems, device, used = pipeline._separate(gpu_model, mix, "cuda", "auto", Reporter(out, True), defaulted=True)
    assert device == "cpu" and used is cpu_model
    assert gpu_model.devices == ["cuda"] and cpu_model.devices == ["cpu"]
    assert any("retrying on CPU with htdemucs_6s" in e["message"] for e in events(out))
    # Already the CPU default: nothing to swap.
    same = OomOnCuda("htdemucs_6s")
    same.load("cuda")
    assert pipeline._separate(same, mix, "cuda", "auto", Reporter(io.StringIO(), True), defaulted=True)[2] is same


def test_explicit_cuda_does_not_fall_back():
    sep = OomOnCuda()
    sep.load("cuda")
    with pytest.raises(EngineError) as err:
        pipeline._separate(sep, np.ones((2, 100), np.float32), "cuda", "cuda", Reporter(io.StringIO(), True))
    assert err.value.error_type == "separation"


def run_process(monkeypatch, tmp_path, separator, device="auto", model="fake", has_cuda=True):
    """`pipeline.process` on a short generated WAV with a fake separator and a pretend GPU."""
    from .conftest import write_wav

    wav = write_wav(tmp_path / "tone.wav", synth.to_stereo(synth.tone(220.0, 3.0, 44100) * 0.3))
    monkeypatch.setattr(torch.cuda, "is_available", lambda: has_cuda)
    monkeypatch.setattr(pipeline, "get_separator", lambda name: separator)
    out = io.StringIO()
    result_path = pipeline.process(wav, tmp_path / "out", device, model, Reporter(out, json_mode=True))
    return result_path, events(out)


@needs_ffmpeg
def test_out_of_memory_while_loading_the_model_also_retries_on_cpu(monkeypatch, tmp_path):
    sep = OomOnCuda(at_load=True)
    result_path, evs = run_process(monkeypatch, tmp_path, sep)
    assert sep.devices == ["cuda", "cpu"]
    assert check_events([json.dumps(e) for e in evs] + [DONE]) == [] and check_result(result_path) == []
    assert json.loads(result_path.read_text(encoding="utf-8"))["separator"]["device"] == "cpu"
    retry = [e for e in evs if "retrying on CPU" in e["message"]]
    assert [e["stage"] for e in retry] == ["load_model"]


@needs_ffmpeg
def test_out_of_memory_while_loading_with_explicit_cuda_is_a_device_error(monkeypatch, tmp_path):
    with pytest.raises(EngineError) as err:
        run_process(monkeypatch, tmp_path, OomOnCuda(at_load=True), device="cuda")
    assert (err.value.error_type, err.value.stage) == ("device", "load_model")


class NotANumber(OomOnCuda):
    def separate(self, mix, progress=None):
        broken = mix / 2
        broken[0, 10] = np.nan
        return {"a": broken, "b": mix / 2}


@needs_ffmpeg
def test_invalid_samples_from_the_separator_are_an_error_not_a_broken_result(monkeypatch, tmp_path):
    with pytest.raises(EngineError) as err:
        run_process(monkeypatch, tmp_path, NotANumber(), device="cpu")
    assert err.value.error_type == "separation" and "a" in err.value.message
    assert not (tmp_path / "out" / "result.json").exists()
    assert not list((tmp_path / "out" / "stems").iterdir())


def test_default_model_depends_on_the_device(monkeypatch):
    from music_encoder_engine.separation import default_model

    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    assert default_model("auto") == "bs_roformer_sw" and default_model("cuda") == "bs_roformer_sw"
    assert default_model("cpu") == "htdemucs_6s"
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    assert default_model("auto") == "htdemucs_6s" and default_model("cpu") == "htdemucs_6s"
    assert default_model("cuda") == "bs_roformer_sw"  # that run ends in a device error, not a swap


@pytest.mark.parametrize("has_cuda, device, model, expected, announced", [
    (False, "auto", None, "htdemucs_6s", True),   # no CUDA: the fast model, and the stream says so
    (True, "cpu", None, "htdemucs_6s", True),     # CPU asked for explicitly: same
    (True, "auto", None, "bs_roformer_sw", False),
    (False, "auto", "bs_roformer_sw", "bs_roformer_sw", False),  # an explicit choice is never replaced
    (False, "cuda", None, "bs_roformer_sw", False),
])
def test_process_picks_the_model_for_the_device(monkeypatch, tmp_path, has_cuda, device, model, expected, announced):
    """`process` without --model: which separator is built. The run stops at the missing input."""
    built = []

    def fake_get_separator(name):
        built.append(name)
        return OomOnCuda()

    monkeypatch.setattr(torch.cuda, "is_available", lambda: has_cuda)
    monkeypatch.setattr(pipeline, "get_separator", fake_get_separator)
    out = io.StringIO()
    with pytest.raises(EngineError) as err:
        pipeline.process(tmp_path / "missing.mp4", tmp_path / "out", device, model, Reporter(out, json_mode=True))
    assert err.value.error_type == "input"
    assert built == [expected]
    said_so = [e for e in events(out) if "using htdemucs_6s" in e["message"]]
    assert bool(said_so) is announced
    assert all(e["stage"] == "start" and e["percent"] == 0 for e in said_so)


def test_cuda_requested_without_cuda_is_a_device_error(monkeypatch):
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    monkeypatch.setattr(pipeline, "mps_available", lambda: False)  # no Apple GPU either, also on a Mac
    with pytest.raises(EngineError) as err:
        pipeline.resolve_device("cuda")
    assert err.value.error_type == "device"
    assert pipeline.resolve_device("auto") == "cpu"


@needs_ffmpeg
def test_the_chords_are_ready_when_the_run_finishes(monkeypatch, tmp_path):
    """v0.4: `process` ends with the play-along chords (and the beats tab and drums reuse)."""
    result_path, evs = run_process(monkeypatch, tmp_path, OomOnCuda(), device="cpu")
    assert check_events([json.dumps(e) for e in evs] + [DONE]) == [] and check_result(result_path) == []
    chords = json.loads((tmp_path / "out" / "playalong" / "chords.json").read_text(encoding="utf-8"))
    assert chords["kind"] == "chords" and chords["chords"]
    assert (tmp_path / "out" / "playalong" / "beats.json").is_file()
    said = [e["message"] for e in evs if e["stage"] == "describe"]
    assert "Finding the chords" in said and said[-1] == "Description ready"


@needs_ffmpeg
def test_a_failure_finding_the_chords_never_fails_the_run(monkeypatch, tmp_path):
    from music_encoder_engine.playalong import chords

    def broken(*a, **k):
        raise RuntimeError("simulated")

    monkeypatch.setattr(chords, "run_chords", broken)
    result_path, evs = run_process(monkeypatch, tmp_path, OomOnCuda(), device="cpu")
    assert check_result(result_path) == []
    assert not (tmp_path / "out" / "playalong" / "chords.json").exists()


@needs_ffmpeg
def test_total_includes_analysis_and_manifest_is_atomically_replaced(monkeypatch, tmp_path):
    # Advance a virtual clock only after the preliminary manifest is readable.
    elapsed = 0
    real = pipeline.time.perf_counter
    monkeypatch.setattr(pipeline.time, "perf_counter", lambda: real() + elapsed)

    def analyse(folder):
        nonlocal elapsed
        assert json.loads((folder / "result.json").read_text())["stems"]
        elapsed += 10

    monkeypatch.setattr(pipeline, "precompute_chords", analyse)
    path, _ = run_process(monkeypatch, tmp_path, OomOnCuda(), device="cpu")
    assert json.loads(path.read_text())["timings"]["total_s"] >= 10
    assert not (path.parent / "result.json.tmp").exists()
