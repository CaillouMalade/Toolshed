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


def test_cuda_requested_without_cuda_is_a_device_error(monkeypatch):
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    with pytest.raises(EngineError) as err:
        pipeline.resolve_device("cuda")
    assert err.value.error_type == "device"
    assert pipeline.resolve_device("auto") == "cpu"
