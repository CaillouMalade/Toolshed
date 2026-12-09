"""`rework`: change the parts of a finished run. Runs on a run folder made by `process` with the
weightless `hpss-baseline` separator; the models that redo or split a part are small fakes, so
no weights are needed. All audio is synthesised."""

import io
import json
import subprocess
import sys

import numpy as np
import pytest

from music_encoder_engine import pipeline, rework, synth
from music_encoder_engine.contract import check_events, check_result
from music_encoder_engine.decode import load_wav, write_wav
from music_encoder_engine.errors import EngineError
from music_encoder_engine.progress import Reporter
from music_encoder_engine.separation import REGISTRY
from music_encoder_engine.separation.base import Separator

from .conftest import needs_ffmpeg
from .conftest import write_wav as write_test_wav

pytestmark = needs_ffmpeg


class Fake(Separator):
    """`parts` maps each output to a gain applied to the input: a stand-in for a real model."""

    def __init__(self, name, parts):
        self.name = name
        self.parts = parts

    @property
    def sources(self):
        return list(self.parts)

    @property
    def sample_rate(self):
        return 44100

    @property
    def uses_accelerator(self):
        return False

    def load(self, device):
        pass

    def separate(self, mix, progress=None):
        if progress:
            progress(1.0, "chunk 1/1")
        return {k: (mix * g).astype(np.float32) for k, g in self.parts.items()}


@pytest.fixture
def fakes(monkeypatch):
    monkeypatch.setitem(REGISTRY, "fake_4", lambda: Fake("fake_4", {"drums": 0.2, "bass": 0.3, "other": 0.3, "vocals": 0.2}))
    monkeypatch.setitem(REGISTRY, "fake_6", lambda: Fake("fake_6", {"drums": 0.1, "bass": 0.1, "other": 0.2, "vocals": 0.1,
                                                                   "guitar": 0.2, "piano": 0.3}))
    monkeypatch.setitem(REGISTRY, "fake_guitar", lambda: Fake("fake_guitar", {"guitar": 0.4, "other": 0.6}))


@pytest.fixture(scope="module")
def first_run(tmp_path_factory):
    """One `process` run, copied fresh for every test (separating takes a few seconds). A float
    WAV run, as every run was before the FLAC prototype (storage.py): these tests check that such
    runs keep working exactly as before; test_storage.py does the same for FLAC runs."""
    import os

    from music_encoder_engine import storage

    root = tmp_path_factory.mktemp("rework")
    band = synth.band_mix(8.0, 44100)
    wav = write_test_wav(root / "band.wav", synth.to_stereo(sum(band.values())))
    out = root / "run"
    before = os.environ.get(storage.FORMAT_ENV)
    os.environ[storage.FORMAT_ENV] = "wav"
    try:
        pipeline.process(wav, out, "cpu", "hpss-baseline", Reporter(io.StringIO(), True))
    finally:
        if before is None:
            del os.environ[storage.FORMAT_ENV]
        else:
            os.environ[storage.FORMAT_ENV] = before
    return out


@pytest.fixture
def run(first_run, tmp_path):
    import shutil

    copy = tmp_path / "run"
    shutil.copytree(first_run, copy)
    return copy


def result_of(run):
    return json.loads((run / "result.json").read_text(encoding="utf-8"))


def parts_of(run):
    r = result_of(run)
    return {s["name"]: load_wav(run / s["path"])[0] for s in r["stems"]}


def total(parts):
    return np.sum(np.stack(list(parts.values())), axis=0)


def do(run, action, **kw):
    stream = io.StringIO()
    path = rework.rework(run, action, Reporter(stream, True), **kw)
    lines = stream.getvalue().splitlines()
    assert check_events(lines + [json.dumps({"event": "done", "stage": "done", "percent": 100, "message": "",
                                             "result_path": str(path)})]) == []
    assert check_result(path) == []
    return result_of(run)


# ---------- the spectral helpers ----------

def test_the_blocks_add_up_to_one_pass_over_the_whole_track(monkeypatch):
    rng = np.random.default_rng(1)
    x = rng.standard_normal((2, 50_000)).astype(np.float32)
    monkeypatch.setattr(rework, "BLOCK", 12_345)  # several blocks, with a short last one
    back = rework.cellwise([x], lambda spec: spec)  # "change by itself" doubles the signal
    assert np.max(np.abs(back[0] - x)) < 1e-4
    assert np.max(np.abs(rework.cellwise([x], lambda spec: spec * 0)[0])) == 0
    short = rng.standard_normal((2, 1000)).astype(np.float32)  # shorter than one window
    assert np.max(np.abs(rework.cellwise([short], lambda spec: spec)[0] - short)) < 1e-4


def test_the_gate_is_even_at_half_and_smooth():
    assert rework.gate(0.5) == pytest.approx(0.5, abs=1e-6)
    assert rework.gate(0.3) == pytest.approx(0.155, abs=0.001)
    assert rework.gate(0.7) == pytest.approx(0.845, abs=0.001)
    assert rework.gate(0.0) == 0 and rework.gate(1.0) == pytest.approx(1.0)


# ---------- process keeps the original ----------

def test_process_keeps_the_decoded_mix_next_to_the_parts(run):
    r = result_of(run)
    assert r["mix"] == {"path": "mix.wav"}
    mix, sr = load_wav(run / "mix.wav")
    assert sr == 44100 and mix.shape == (2, r["audio"]["num_samples"])
    # hpss-baseline's parts add up to the mix, so the kept file is that mix.
    assert np.max(np.abs(total(parts_of(run)) - mix)) < 1e-4


# ---------- bleed ----------

@pytest.mark.parametrize("amount", [-1.0, -0.5, 0.5, 1.0])
def test_bleed_moves_sound_between_parts_and_keeps_their_sum(run, amount):
    before = parts_of(run)
    r = do(run, "bleed", part="drums", amount=amount)
    after = parts_of(run)
    assert np.max(np.abs(total(after) - total(before))) < 1e-4
    energy = lambda a: float(np.sum(a ** 2))  # noqa: E731
    if amount < 0:
        assert energy(after["drums"]) < energy(before["drums"])
    else:
        assert energy(after["drums"]) > energy(before["drums"])
    assert [e["action"] for e in r["edits"]] == ["bleed"] and r["edits"][0]["amount"] == amount
    assert r["stems"][0]["path"] == f"stems/drums.e{r['edits'][0]['id']}.wav"
    # The first separation's files are still there, untouched.
    for name, audio in before.items():
        assert np.array_equal(load_wav(run / "stems" / f"{name}.wav")[0], audio)


def test_a_new_bleed_amount_replaces_the_last_one_and_zero_removes_it(run):
    original = result_of(run)["stems"]
    do(run, "bleed", part="bass", amount=-0.5)
    r = do(run, "bleed", part="bass", amount=-1.0)
    assert len(r["edits"]) == 1 and r["edits"][0]["amount"] == -1.0
    r = do(run, "bleed", part="bass", amount=0.0)
    assert r.get("edits") == [] and r["stems"] == original
    assert sorted(p.name for p in (run / "stems").iterdir()) == ["bass.wav", "drums.wav", "other.wav"]


def test_bleed_on_another_part_stacks(run):
    do(run, "bleed", part="bass", amount=-0.5)
    r = do(run, "bleed", part="drums", amount=0.5)
    assert [(e["part"], e["amount"]) for e in r["edits"]] == [("bass", -0.5), ("drums", 0.5)]


# ---------- redo and split ----------

def test_redo_replaces_the_part_with_the_models_estimate_and_keeps_the_sum(run, fakes):
    before = parts_of(run)
    mix = load_wav(run / "mix.wav")[0]
    r = do(run, "redo", part="bass", model="fake_4")
    after = parts_of(run)
    assert np.max(np.abs(after["bass"] - 0.3 * mix)) < 1e-6
    assert np.max(np.abs(total(after) - total(before))) < 1e-4
    edit = r["edits"][0]
    assert (edit["action"], edit["part"], edit["model"]) == ("redo", "bass", "fake_4")
    assert edit["previous_stems"][1]["path"] == "stems/bass.wav"
    assert "fake_4" in edit["label"]
    assert edit["first_download"] is False  # a model the engine does not know the weights of


def test_a_change_says_when_it_downloaded_its_model_first(run, fakes, monkeypatch):
    from music_encoder_engine import rework

    monkeypatch.setattr(rework, "_first_download", lambda name: name == "fake_4")
    assert do(run, "redo", part="bass", model="fake_4")["edits"][-1]["first_download"] is True
    assert do(run, "bleed", part="bass", amount=-0.5)["edits"][-1]["first_download"] is False


def test_split_moves_what_the_specialist_finds_into_a_new_part(run, fakes):
    before = parts_of(run)
    r = do(run, "split", part="other", model="fake_guitar")
    after = parts_of(run)
    assert [s["name"] for s in r["stems"]] == ["drums", "bass", "other", "guitar"]
    assert np.max(np.abs(after["guitar"] - 0.4 * before["other"])) < 1e-6
    assert np.max(np.abs(after["other"] - 0.6 * before["other"])) < 1e-6
    assert np.max(np.abs(total(after) - total(before))) < 1e-4
    assert r["separator"]["sources"] == ["drums", "bass", "other"], "what the model made is unchanged"
    assert "Guitar found in the rest" in r["edits"][0]["label"]


def test_a_six_part_model_inside_other_moves_out_only_the_missing_instruments(run, fakes):
    before = parts_of(run)
    r = do(run, "split", part="other", model="fake_6")
    after = parts_of(run)
    # The run (made by hpss-baseline) has drums, bass and other: the vocals are missing too.
    assert [s["name"] for s in r["stems"]] == ["drums", "bass", "other", "vocals", "guitar", "piano"]
    assert np.max(np.abs(after["piano"] - 0.3 * before["other"])) < 1e-6
    assert np.max(np.abs(after["guitar"] - 0.2 * before["other"])) < 1e-6
    for name in ("drums", "bass"):  # what it found of them in Other stays in Other
        assert np.array_equal(after[name], before[name]), name
    assert np.max(np.abs(total(after) - total(before))) < 1e-4
    assert sorted(r["edits"][0]["changed"]) == ["guitar", "other", "piano", "vocals"]


def test_split_into_a_part_the_run_has_adds_to_it(run, fakes):
    do(run, "split", part="other", model="fake_guitar")
    before = parts_of(run)
    do(run, "split", part="other", model="fake_guitar")
    after = parts_of(run)
    assert np.max(np.abs(after["guitar"] - (before["guitar"] + 0.4 * before["other"]))) < 1e-6


def test_undo_and_reset_go_back_exactly_and_remove_the_edit_files(run, fakes):
    original = result_of(run)
    files = lambda: sorted(p.name for p in (run / "stems").iterdir())  # noqa: E731
    first = files()
    do(run, "split", part="other", model="fake_guitar")
    after_split = result_of(run)
    do(run, "bleed", part="drums", amount=-0.5)
    r = do(run, "undo")
    assert r["stems"] == after_split["stems"] and len(r["edits"]) == 1
    r = do(run, "reset")
    assert r["stems"] == original["stems"] and r["edits"] == []
    assert r["description"]["summary"] == original["description"]["summary"]
    assert files() == first


def test_nothing_to_undo_unknown_parts_and_missing_models_are_input_errors(run, fakes):
    with pytest.raises(EngineError, match="nothing to undo") as e:
        rework.rework(run, "undo", Reporter(io.StringIO(), True))
    assert e.value.error_type == "input"
    with pytest.raises(EngineError, match="no part called 'piano'"):
        rework.rework(run, "bleed", Reporter(io.StringIO(), True), part="piano", amount=0.5)
    with pytest.raises(EngineError, match="fake_guitar has no bass part"):
        rework.rework(run, "redo", Reporter(io.StringIO(), True), part="bass", model="fake_guitar")
    with pytest.raises(EngineError, match="not a finished run"):
        rework.rework(run / "stems", "undo", Reporter(io.StringIO(), True))


def test_without_a_kept_mix_the_sum_of_the_parts_stands_in(run, fakes):
    (run / "mix.wav").unlink()
    r = result_of(run)
    del r["mix"]
    (run / "result.json").write_text(json.dumps(r), encoding="utf-8")
    summed = total(parts_of(run))
    do(run, "redo", part="bass", model="fake_4")
    assert np.max(np.abs(parts_of(run)["bass"] - 0.3 * summed)) < 1e-5


def test_files_left_by_a_stopped_rework_are_removed_but_never_the_first_parts(run):
    stray = run / "stems" / "drums.e7.wav"
    write_wav(stray, np.zeros((2, 10), np.float32), 44100)
    do(run, "bleed", part="drums", amount=-0.25)
    assert not stray.exists()
    assert (run / "stems" / "drums.wav").exists()
    assert result_of(run)["edits"][0]["id"] == 1, "the stray file was removed before an id was chosen"


# ---------- command line ----------

def run_cli(*args):
    return subprocess.run([sys.executable, "-m", "music_encoder_engine", *map(str, args)],
                          capture_output=True, text=True, encoding="utf-8", timeout=600)


def test_rework_on_the_command_line_follows_the_contract(run):
    proc = run_cli("rework", run, "--bleed", "bass", "--amount", "0.5", "--json")
    assert proc.returncode == 0, proc.stderr
    lines = proc.stdout.splitlines()
    assert check_events(lines) == []
    assert json.loads(lines[-1])["result_path"] == str((run / "result.json").resolve())
    proc = run_cli("rework", run, "--undo", "--json")
    assert proc.returncode == 0 and result_of(run)["edits"] == []

    bad = run_cli("rework", run, "--undo", "--json")
    assert bad.returncode == 1
    last = json.loads(bad.stdout.splitlines()[-1])
    assert (last["event"], last["error_type"]) == ("error", "input")
    assert run_cli("rework", run, "--redo", "bass", "--json").returncode == 2, "--redo needs --model"
    assert run_cli("rework", run, "--bleed", "bass", "--amount", "3").returncode == 2
