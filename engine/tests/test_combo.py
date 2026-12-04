"""The ensemble and cascade separators, with fake members (no weights, no GPU)."""

import numpy as np
import pytest

from music_encoder_engine.separation.base import Separator
from music_encoder_engine.separation.combo import CascadeSeparator, EnsembleSeparator

SIX = ["drums", "bass", "other", "vocals", "guitar", "piano"]
FOUR = ["drums", "bass", "other", "vocals"]


class Fixed(Separator):
    """Returns a fixed fraction of the mix per stem; records where it was loaded."""

    def __init__(self, name, fractions: dict, peak=None):
        self.name, self.fractions, self.peak = name, fractions, peak
        self.devices, self.model, self.device = [], None, "cpu"

    @property
    def sources(self):
        return list(self.fractions)

    @property
    def sample_rate(self):
        return 44100

    def load(self, device):
        self.devices.append(device)

    def separate(self, mix, progress=None):
        if progress:
            progress(1.0, "done")
        return {k: (f * mix).astype(np.float32) for k, f in self.fractions.items()}

    def peak_memory_mb(self):
        return self.peak


MIX = np.random.default_rng(0).standard_normal((2, 1000)).astype(np.float32)


def test_partner_averages_shared_stems_and_keeps_guitar_and_piano():
    primary = Fixed("six", dict(zip(SIX, [0.2, 0.2, 0.1, 0.3, 0.15, 0.05])), peak=100.0)
    partner = Fixed("four", dict(zip(FOUR, [0.3, 0.1, 0.2, 0.4])), peak=300.0)
    ens = EnsembleSeparator("ens", primary, partners=[partner])
    ens.load("cpu")
    calls = []
    out = ens.separate(MIX, lambda f, m: calls.append((f, m)))
    assert list(out) == SIX == ens.sources
    np.testing.assert_allclose(out["drums"], 0.25 * MIX, atol=1e-6)
    np.testing.assert_allclose(out["bass"], 0.15 * MIX, atol=1e-6)
    np.testing.assert_allclose(out["vocals"], 0.35 * MIX, atol=1e-6)
    np.testing.assert_allclose(out["guitar"], 0.15 * MIX, atol=1e-6)  # untouched
    np.testing.assert_allclose(out["piano"], 0.05 * MIX, atol=1e-6)  # untouched
    # everything else: primary 0.30, partner 0.20 -> average 0.25, so "other" gives up 0.05
    np.testing.assert_allclose(out["other"], 0.05 * MIX, atol=1e-6)
    np.testing.assert_allclose(sum(out.values()), 1.0 * MIX, atol=1e-5)
    assert ens.peak_memory_mb() == 300.0  # the largest member, not the sum
    assert [f for f, _ in calls] == [0.5, 1.0] and "four (2/2)" in calls[-1][1]
    assert ens.info()["members"] == ["six", "four"]


def test_guitar_partner_averages_guitar_and_balances_with_other():
    primary = Fixed("six", dict(zip(SIX, [0.2, 0.2, 0.1, 0.3, 0.15, 0.05])))
    guitar = Fixed("g", {"guitar": 0.25, "other": 0.75})
    out = EnsembleSeparator("ens", primary, guitar_partner=guitar).separate(MIX)
    np.testing.assert_allclose(out["guitar"], 0.20 * MIX, atol=1e-6)
    np.testing.assert_allclose(out["other"], 0.05 * MIX, atol=1e-6)
    np.testing.assert_allclose(sum(out.values()), MIX, atol=1e-5)


def test_members_are_built_on_cpu_then_run_on_the_requested_device():
    primary = Fixed("six", dict.fromkeys(SIX, 1 / 6))
    partner = Fixed("four", dict.fromkeys(FOUR, 0.25))
    ens = EnsembleSeparator("ens", primary, partners=[partner])
    ens.load("cuda")
    assert primary.devices == ["cpu"] and partner.devices == ["cpu"]
    ens.separate(MIX)
    assert primary.devices == ["cpu", "cuda"] and partner.devices == ["cpu", "cuda"]
    ens.load("cpu")  # what the pipeline does after a CUDA out-of-memory error
    ens.separate(MIX)
    assert primary.devices[-1] == "cpu"


def test_rejects_members_that_cannot_be_combined():
    with pytest.raises(ValueError):
        EnsembleSeparator("x", Fixed("six", dict.fromkeys(SIX, 1 / 6)),
                          partners=[Fixed("g", {"guitar": 0.5, "other": 0.5})])
    with pytest.raises(ValueError):
        EnsembleSeparator("x", Fixed("four", dict.fromkeys(FOUR, 0.25)),
                          guitar_partner=Fixed("g", {"guitar": 0.5, "other": 0.5}))


def test_cascade_runs_the_second_model_on_what_the_specialist_left():
    vocals = Fixed("v", {"vocals": 0.4, "other": 0.6}, peak=200.0)
    six = Fixed("six", dict(zip(SIX, [0.2, 0.2, 0.1, 0.3, 0.15, 0.05])), peak=100.0)
    cas = CascadeSeparator("cas", vocals, "vocals", six)
    cas.load("cuda")
    assert vocals.devices == ["cpu"] and six.devices == ["cpu"]
    out = cas.separate(MIX)
    assert list(out) == SIX == cas.sources
    # the six-stem model saw 0.6 * mix; its own "vocals" share of that is added to the specialist's
    np.testing.assert_allclose(out["drums"], 0.2 * 0.6 * MIX, atol=1e-6)
    np.testing.assert_allclose(out["vocals"], (0.4 + 0.3 * 0.6) * MIX, atol=1e-6)
    np.testing.assert_allclose(sum(out.values()), MIX, atol=1e-5)
    assert cas.peak_memory_mb() == 200.0 and cas.info()["members"] == ["v", "six"]
    assert vocals.devices[-1] == "cuda" and six.devices[-1] == "cuda"
    with pytest.raises(ValueError):
        CascadeSeparator("x", Fixed("g", {"guitar": 0.5, "other": 0.5}), "vocals", six)


def test_reports_the_precision_of_the_device_members_run_on():
    class Half(Fixed):
        def info(self):
            return {"precision": self.precision_on(self.device)}

        def precision_on(self, device):
            return "fp16" if device == "cuda" else "fp32"

    cas = CascadeSeparator("cas", Fixed("v", {"vocals": 0.4, "other": 0.6}), "vocals",
                           Half("six", dict.fromkeys(SIX, 1 / 6)))
    cas.load("cuda")
    cas.separate(MIX)  # members are parked on the CPU afterwards
    assert cas.info()["precision"] == "fp16"
    cas.load("cpu")
    assert cas.info()["precision"] == "fp32"
