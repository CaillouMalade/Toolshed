"""Apple Silicon logic with a mocked platform: no Mac, no Apple GPU and no model needed.

What these tests show: the engine's choices (device, default model, fallback to the processor,
what `models --json` says) are right *if* PyTorch reports what a Mac reports. They do not show
that PyTorch or the models actually run on an Apple GPU: that needs a real Mac.
"""

import io
import json
import os

import numpy as np
import pytest
import torch

from music_encoder_engine import cli, pipeline, separation, synth
from music_encoder_engine.contract import check_events, check_models, check_result
from music_encoder_engine.errors import EngineError
from music_encoder_engine.progress import Reporter
from music_encoder_engine.separation.base import Separator

from .conftest import needs_ffmpeg


def pretend(monkeypatch, cuda: bool, mps: bool) -> None:
    """Make PyTorch, and the listing's quick checks that do not import it (v0.4), report a
    machine with or without CUDA and an Apple GPU."""
    from music_encoder_engine import separation

    monkeypatch.setattr(torch.cuda, "is_available", lambda: cuda)
    monkeypatch.setattr(torch.backends.mps, "is_available", lambda: mps)
    monkeypatch.setattr(separation, "cuda_available_quick", lambda: cuda)
    monkeypatch.setattr(separation, "mps_available_quick", lambda: mps)


class FailsOnApple(Separator):
    """Raises what PyTorch raises for an operation the Apple GPU lacks, on `mps` only."""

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
        if self.at_load and device == "mps":
            raise NotImplementedError("The operator 'aten::fake' is not currently implemented for the MPS device")

    def separate(self, mix, progress=None):
        if self.devices[-1] == "mps":
            raise RuntimeError("MPS backend out of memory (simulated)")
        return {"a": mix / 2, "b": mix / 2}


def events(stream):
    return [json.loads(line) for line in stream.getvalue().splitlines()]


DONE = json.dumps({"event": "done", "stage": "done", "percent": 100, "message": "", "result_path": "x"})


def test_auto_prefers_cuda_then_the_apple_gpu_then_the_processor(monkeypatch):
    pretend(monkeypatch, cuda=False, mps=True)
    assert pipeline.resolve_device("auto") == "mps"
    assert pipeline.resolve_device("mps") == "mps"
    assert pipeline.resolve_device("cpu") == "cpu"
    assert separation.accelerator() == "mps"
    pretend(monkeypatch, cuda=True, mps=True)
    assert pipeline.resolve_device("auto") == "cuda"
    pretend(monkeypatch, cuda=False, mps=False)
    assert pipeline.resolve_device("auto") == "cpu" and separation.accelerator() is None


def test_asking_for_the_apple_gpu_without_one_is_a_device_error(monkeypatch):
    pretend(monkeypatch, cuda=True, mps=False)
    with pytest.raises(EngineError) as err:
        pipeline.resolve_device("mps")
    assert (err.value.error_type, err.value.stage) == ("device", "load_model")


def test_a_broken_mps_backend_counts_as_no_apple_gpu(monkeypatch):
    def broken():
        raise RuntimeError("MPS not built")

    monkeypatch.setattr(torch.backends.mps, "is_available", broken)
    assert separation.mps_available() is False


def test_without_cuda_a_mac_gets_the_fast_default_model(monkeypatch):
    """The README's promise for machines without CUDA holds on Apple Silicon too."""
    pretend(monkeypatch, cuda=False, mps=True)
    assert separation.default_model("auto") == separation.CPU_DEFAULT_MODEL == "htdemucs_6s"
    assert separation.default_model("mps") == "htdemucs_6s"
    assert separation.default_model("cpu") == "htdemucs_6s"
    assert separation.default_model("cuda") == "bs_roformer_sw"  # ends in a device error, not a swap


def test_models_listing_on_a_mac(monkeypatch):
    pretend(monkeypatch, cuda=False, mps=True)
    listing = cli.list_models()
    assert check_models(listing) == []
    assert listing["accelerator"] == "mps" and listing["default"] == "htdemucs_6s"
    assert "Apple GPU" in listing["note"] and "not been measured" in listing["note"]
    assert check_models({**listing, "accelerator": "rocm"}) != []


@pytest.mark.parametrize("requested, reported", [("auto", True), ("mps", False)])
def test_an_apple_gpu_failure_retries_on_the_processor_only_in_auto_mode(requested, reported):
    sep, out = FailsOnApple(), io.StringIO()
    sep.load("mps")
    mix = np.ones((2, 100), np.float32)
    if not reported:
        with pytest.raises(RuntimeError):
            pipeline._separate(sep, mix, "mps", requested, Reporter(out, True))
        return
    stems, device, used = pipeline._separate(sep, mix, "mps", requested, Reporter(out, True))
    assert device == "cpu" and used is sep and sep.devices == ["mps", "cpu"]
    np.testing.assert_allclose(stems["a"] + stems["b"], mix)
    assert any("Apple GPU could not run this model, retrying on CPU" in e["message"] for e in events(out))
    assert check_events([json.dumps(e) for e in events(out)] + [DONE]) == []


def test_an_ordinary_error_on_the_processor_is_not_retried():
    class Fails(FailsOnApple):
        def separate(self, mix, progress=None):
            raise RuntimeError("a real bug")

    sep = Fails()
    sep.load("cpu")
    with pytest.raises(RuntimeError, match="a real bug"):
        pipeline._separate(sep, np.ones((2, 10), np.float32), "cpu", "auto", Reporter(io.StringIO(), True))


@needs_ffmpeg
def test_a_model_the_apple_gpu_cannot_load_runs_on_the_processor(monkeypatch, tmp_path):
    from .conftest import write_wav

    pretend(monkeypatch, cuda=False, mps=True)
    sep = FailsOnApple(at_load=True)
    monkeypatch.setattr(pipeline, "get_separator", lambda name: sep)
    wav = write_wav(tmp_path / "tone.wav", synth.to_stereo(synth.tone(220.0, 2.0, 44100) * 0.3))
    out = io.StringIO()
    result_path = pipeline.process(wav, tmp_path / "out", "auto", "fake", Reporter(out, json_mode=True))
    assert sep.devices == ["mps", "cpu"]
    assert check_events([json.dumps(e) for e in events(out)] + [DONE]) == [] and check_result(result_path) == []
    assert json.loads(result_path.read_text(encoding="utf-8"))["separator"]["device"] == "cpu"
    assert [e["stage"] for e in events(out) if "retrying on CPU" in e["message"]] == ["load_model"]


def test_a_run_on_the_apple_gpu_says_which_model_and_why(monkeypatch, tmp_path):
    pretend(monkeypatch, cuda=False, mps=True)
    built = []
    monkeypatch.setattr(pipeline, "get_separator", lambda name: built.append(name) or FailsOnApple(name))
    out = io.StringIO()
    with pytest.raises(EngineError):  # stops at the missing input, after choosing the model
        pipeline.process(tmp_path / "missing.mp4", tmp_path / "out", "auto", None, Reporter(out, True))
    assert built == ["htdemucs_6s"]
    assert any("using htdemucs_6s on the Apple GPU" in e["message"] for e in events(out))


@needs_ffmpeg
def test_a_run_on_the_apple_gpu_writes_a_valid_result(monkeypatch, tmp_path):
    from .conftest import write_wav

    class WorksOnApple(FailsOnApple):
        def separate(self, mix, progress=None):
            return {"a": mix / 2, "b": mix / 2}

    pretend(monkeypatch, cuda=False, mps=True)
    sep = WorksOnApple()
    monkeypatch.setattr(pipeline, "get_separator", lambda name: sep)
    wav = write_wav(tmp_path / "tone.wav", synth.to_stereo(synth.tone(220.0, 2.0, 44100) * 0.3))
    result_path = pipeline.process(wav, tmp_path / "out", "auto", "fake", Reporter(io.StringIO(), True))
    assert sep.devices == ["mps"] and check_result(result_path) == []
    result = json.loads(result_path.read_text(encoding="utf-8"))
    assert result["separator"]["device"] == "mps" and result["resources"]["peak_vram_mb"] is None


def test_on_a_mac_the_cli_lets_missing_gpu_operations_fall_back(monkeypatch, tmp_path):
    """PYTORCH_ENABLE_MPS_FALLBACK must be set before torch is first used by a Mac run."""
    # `main` sets these in this process (`--device cpu` sets CUDA_VISIBLE_DEVICES): setenv then
    # delenv makes monkeypatch restore them afterwards, or the tests that start the engine
    # later would see no GPU. (delenv alone records nothing when the variable is absent.)
    for name in ("PYTORCH_ENABLE_MPS_FALLBACK", "CUDA_VISIBLE_DEVICES"):
        monkeypatch.setenv(name, "x")
        monkeypatch.delenv(name)
    monkeypatch.setattr(cli.sys, "platform", "darwin")
    code = cli.main(["process", str(tmp_path / "missing.wav"), "--out", str(tmp_path / "out")])
    assert code == 1  # the input does not exist
    assert os.environ.get("PYTORCH_ENABLE_MPS_FALLBACK") == "1"
    monkeypatch.delenv("PYTORCH_ENABLE_MPS_FALLBACK")
    cli.main(["process", str(tmp_path / "missing.wav"), "--out", str(tmp_path / "out"), "--device", "cpu"])
    assert "PYTORCH_ENABLE_MPS_FALLBACK" not in os.environ
