"""Device handling in the pipeline, with a fake separator (no model, no GPU needed)."""

import io
import json

import numpy as np
import pytest
import torch

from music_encoder_engine import pipeline
from music_encoder_engine.errors import EngineError
from music_encoder_engine.progress import Reporter
from music_encoder_engine.separation.base import Separator


class OomOnCuda(Separator):
    """Raises CUDA out-of-memory when loaded on cuda, splits the mix in two halves on cpu."""

    def __init__(self):
        self.devices = []

    @property
    def sources(self):
        return ["a", "b"]

    @property
    def sample_rate(self):
        return 44100

    def load(self, device):
        self.devices.append(device)

    def separate(self, mix, progress=None):
        if self.devices[-1] == "cuda":
            raise torch.cuda.OutOfMemoryError("CUDA out of memory (simulated)")
        return {"a": mix / 2, "b": mix / 2}


def events(stream):
    return [json.loads(line) for line in stream.getvalue().splitlines()]


def test_auto_mode_retries_on_cpu_after_oom():
    sep, out = OomOnCuda(), io.StringIO()
    sep.load("cuda")
    mix = np.ones((2, 100), np.float32)
    stems, device = pipeline._separate(sep, mix, "cuda", "auto", Reporter(out, json_mode=True))
    assert device == "cpu" and sep.devices == ["cuda", "cpu"]
    np.testing.assert_allclose(stems["a"] + stems["b"], mix)
    assert any("retrying on CPU" in e["message"] for e in events(out))


def test_explicit_cuda_does_not_fall_back():
    sep = OomOnCuda()
    sep.load("cuda")
    with pytest.raises(EngineError) as err:
        pipeline._separate(sep, np.ones((2, 100), np.float32), "cuda", "cuda", Reporter(io.StringIO(), True))
    assert err.value.error_type == "separation"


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
    with pytest.raises(EngineError) as err:
        pipeline.resolve_device("cuda")
    assert err.value.error_type == "device"
    assert pipeline.resolve_device("auto") == "cpu"
