"""The storage prototype (storage.py, branch proto-storage): runs keep 16-bit FLAC parts at one
gain per run, every reader undoes it, reworks keep only what undo needs, and a song separated
again shares its original. Float WAV runs are covered by test_rework.py. All audio is synthesised."""

import io
import json
import os
import shutil

import numpy as np
import pytest
import soundfile as sf

from music_encoder_engine import pipeline, rework, storage, synth
from music_encoder_engine.contract import check_result
from music_encoder_engine.errors import EngineError
from music_encoder_engine.progress import Reporter

from .conftest import needs_ffmpeg
from .conftest import write_wav as write_test_wav

STEP = 1 / 32768  # one 16-bit step at full scale


def result_of(run):
    return json.loads((run / "result.json").read_text(encoding="utf-8"))


def parts_of(run):
    r = result_of(run)
    return {s["name"]: storage.read_part(run / s["path"], storage.stem_gain(r))[0] for s in r["stems"]}


def mix_of(run):
    r = result_of(run)
    return storage.read_part(run / r["mix"]["path"], storage.mix_gain(r))[0]


def total(parts):
    return np.sum(np.stack(list(parts.values())), axis=0)


def do(run, action, **kw):
    path = rework.rework(run, action, Reporter(io.StringIO(), True), **kw)
    assert check_result(path) == []
    return result_of(run)


def files(run):
    return sorted(p.name for p in (run / "stems").iterdir())


# ---------- the format ----------

def test_a_loud_signal_is_stored_at_a_gain_and_read_back_at_its_level(tmp_path):
    rng = np.random.default_rng(3)
    audio = rng.uniform(-0.4, 0.4, (2, 30_000)).astype(np.float32)
    audio[0, 100] = 1.3  # above full scale, as a float part can be
    gain = storage.gain_for(audio)
    assert gain == pytest.approx(storage.HEADROOM / 1.3)
    path = tmp_path / "p.flac"
    assert storage.write_part(path, audio, 44100, storage.FLAC, gain) == 0
    info = sf.info(str(path))
    assert (info.format, info.subtype, info.channels, info.frames) == ("FLAC", "PCM_16", 2, 30_000)
    back, sr = storage.read_part(path, gain)
    assert sr == 44100 and back.shape == audio.shape
    assert np.max(np.abs(back - audio)) <= 0.501 * STEP / gain  # float32 rounding: 0.002 step at most
    assert storage.gain_for(audio * 0.5) == 1.0, "nothing to scale when every sample fits"


def test_clipping_is_counted_not_hidden(tmp_path):
    audio = np.full((2, 10), 1.5, np.float32)
    assert storage.write_part(tmp_path / "c.flac", audio, 44100, storage.FLAC, 1.0) == 20


def test_float_wav_is_still_written_and_read_exactly(tmp_path):
    audio = np.linspace(-1.2, 1.2, 2000, dtype=np.float32).reshape(2, 1000)
    storage.write_part(tmp_path / "p.wav", audio, 44100, storage.WAV)
    assert sf.info(str(tmp_path / "p.wav")).subtype == "FLOAT"
    assert np.array_equal(storage.read_part(tmp_path / "p.wav")[0], audio)


def test_the_gains_of_a_result():
    assert storage.stem_gain({}) == 1.0 and storage.mix_gain({}) == 1.0
    r = {"separator": {"stem_gain": 0.8, "format": "flac"}, "mix": {"path": "mix.flac"}}
    assert storage.stem_gain(r) == 0.8 and storage.mix_gain(r) == 0.8
    r["mix"]["gain"] = 0.5
    assert storage.mix_gain(r) == 0.5 and storage.run_format(r) == "flac"
    assert storage.run_format({"separator": {}}) == "wav"


def test_the_format_of_new_runs(monkeypatch):
    monkeypatch.delenv(storage.FORMAT_ENV, raising=False)
    assert storage.new_run_format() == "flac"
    monkeypatch.setenv(storage.FORMAT_ENV, "WAV")
    assert storage.new_run_format() == "wav"


# ---------- runs ----------

def separate(source, out, fmt="flac"):
    old = os.environ.get(storage.FORMAT_ENV)
    os.environ[storage.FORMAT_ENV] = fmt
    try:
        return pipeline.process(source, out, "cpu", "hpss-baseline", Reporter(io.StringIO(), True))
    finally:
        if old is None:
            del os.environ[storage.FORMAT_ENV]
        else:
            os.environ[storage.FORMAT_ENV] = old


@pytest.fixture(scope="module")
def runs(tmp_path_factory):
    """The same loud synthesised band separated twice, as float WAV and as FLAC."""
    root = tmp_path_factory.mktemp("storage")
    band = synth.band_mix(8.0, 44100)
    mix = synth.to_stereo(sum(band.values()))
    mix = mix * (1.4 / float(np.max(np.abs(mix))))  # louder than full scale: the gain must act
    source = write_test_wav(root / "band.wav", mix.astype(np.float32))
    separate(source, root / "wav", "wav")
    separate(source, root / "flac", "flac")
    return root


@pytest.fixture
def run(runs, tmp_path):
    copy = tmp_path / "run"
    shutil.copytree(runs / "flac", copy)
    return copy


@needs_ffmpeg
def test_a_new_run_keeps_flac_parts_and_original_at_one_gain(runs):
    flac, wav = runs / "flac", runs / "wav"
    r = result_of(flac)
    assert check_result(flac / "result.json") == []
    assert r["separator"]["format"] == "flac" and r["audio"]["sample_format"] == "int16"
    gain = r["separator"]["stem_gain"]
    assert 0.5 < gain < 1, "the 1.4 peak was brought under full scale"
    assert r["mix"] == {"path": "mix.flac"}
    assert all(s["path"] == f"stems/{s['name']}.flac" for s in r["stems"])
    assert not list(flac.rglob("*.wav"))
    # At the track's level, the parts and the original are the float run's to 16-bit precision.
    float_parts = {s["name"]: storage.read_part(wav / s["path"])[0] for s in result_of(wav)["stems"]}
    for name, part in parts_of(flac).items():
        assert np.max(np.abs(part - float_parts[name])) <= 0.5 * STEP / gain + 1e-6
    assert np.max(np.abs(mix_of(flac) - storage.read_part(wav / "mix.wav")[0])) <= 0.5 * STEP / gain + 1e-6
    # The description is measured on the unrounded parts, so it is the float run's.
    assert r["description"] == result_of(wav)["description"]
    assert [s["energy_share"] for s in r["stems"]] == [s["energy_share"] for s in result_of(wav)["stems"]]


@needs_ffmpeg
def test_the_chords_from_flac_parts_are_the_chords_from_float_parts(runs):
    chords = [json.loads((runs / k / "playalong" / "chords.json").read_text(encoding="utf-8")) for k in ("wav", "flac")]
    assert chords[0]["chords"] and chords[0]["chords"] == chords[1]["chords"]
    beats = [json.loads((runs / k / "playalong" / "beats.json").read_text(encoding="utf-8"))["beats"] for k in ("wav", "flac")]
    assert beats[0] == beats[1]


@needs_ffmpeg
def test_a_change_writes_flac_at_the_runs_gain_and_keeps_the_sum(run):
    before = parts_of(run)
    gain = result_of(run)["separator"]["stem_gain"]
    r = do(run, "bleed", part="drums", amount=-0.5)
    assert r["separator"]["stem_gain"] == gain
    assert all(f.endswith(".e1.flac") for f in r["edits"][0]["files"])
    after = parts_of(run)
    assert np.max(np.abs(total(after) - total(before))) < 8 * STEP / gain
    assert np.max(np.abs(after["drums"] - before["drums"])) > 1e-3, "something moved"
    r = do(run, "undo")
    assert r["edits"] == [] and not [f for f in files(run) if ".e" in f]


@needs_ffmpeg
def test_only_the_first_separation_and_the_last_change_are_kept_for_undo(run):
    first = files(run)
    original = result_of(run)["stems"]
    do(run, "bleed", part="drums", amount=-0.5)
    do(run, "bleed", part="bass", amount=-0.5)
    after_two = result_of(run)
    r = do(run, "bleed", part="other", amount=0.5)
    e1, e2, e3 = r["edits"]
    assert e1["previous_stems"] == original, "the first separation stays, for reset"
    assert e2["previous_stems"] is None and e2["undoable"] is False
    assert e3["previous_stems"] == after_two["stems"]
    referenced = {s["path"] for s in r["stems"]} | {s["path"] for s in e1["previous_stems"] + e3["previous_stems"]}
    assert {f"stems/{f}" for f in files(run)} == referenced, "nothing else is on disk"
    # One undo works; the one after says what to do instead; reset always works.
    r = do(run, "undo")
    assert r["stems"] == after_two["stems"]
    with pytest.raises(EngineError, match="first separation") as err:
        rework.rework(run, "undo", Reporter(io.StringIO(), True))
    assert err.value.error_type == "input"
    # A bleed change on the part of a pruned edit stacks instead of replacing what it can't undo.
    r = do(run, "bleed", part="bass", amount=-0.25)
    assert len(r["edits"]) == 3
    r = do(run, "reset")
    assert r["stems"] == original and r["edits"] == [] and files(run) == first


@needs_ffmpeg
def test_a_float_wav_run_stays_float_wav_when_changed(runs, tmp_path):
    old = tmp_path / "old"
    shutil.copytree(runs / "wav", old)
    r = do(old, "bleed", part="drums", amount=-0.5)
    assert r["edits"][0]["files"][0].endswith(".e1.wav")
    assert "stem_gain" not in r["separator"]
    assert sf.info(str(old / r["edits"][0]["files"][0])).subtype == "FLOAT"


@needs_ffmpeg
def test_a_float_wav_run_keeps_every_undo_step_as_v041_did(runs, tmp_path):
    """A song from v0.4.1 changed in the beta: nothing is pruned, so v0.4.1 can still open it and
    undo every change (its rework reads previous_stems as a list, never null)."""
    old = tmp_path / "old"
    shutil.copytree(runs / "wav", old)
    first = result_of(old)["stems"]
    do(old, "bleed", part="drums", amount=-0.5)
    after_one = result_of(old)["stems"]
    do(old, "bleed", part="bass", amount=-0.5)
    r = do(old, "bleed", part="other", amount=0.5)
    assert all(isinstance(e["previous_stems"], list) and "undoable" not in e for e in r["edits"])
    assert all((old / f).is_file() for e in r["edits"] for f in e["files"])
    assert check_result(old / "result.json") == []
    do(old, "undo")
    r = do(old, "undo")
    assert r["stems"] == after_one
    r = do(old, "undo")
    assert r["stems"] == first and r["edits"] == []


@needs_ffmpeg
def test_separating_again_shares_the_original_and_undoes_its_gain(run, tmp_path):
    first = result_of(run)
    second = tmp_path / "second"
    separate(run / "mix.flac", second)
    r = result_of(second)
    assert check_result(second / "result.json") == []
    assert os.path.samefile(run / "mix.flac", second / "mix.flac"), "one file, two names"
    assert r["mix"]["gain"] == first["separator"]["stem_gain"]
    assert r["mix"]["shared_with"] == run.name
    assert np.array_equal(mix_of(second), mix_of(run))
    # The new parts are separated from the original at the track's level, not at the first gain.
    assert np.max(np.abs(total(parts_of(second)) - mix_of(run))) < 8 * STEP
    # Deleting the first version leaves the second one whole.
    shutil.rmtree(run)
    assert np.array_equal(mix_of(second), storage.read_part(second / "mix.flac", r["mix"]["gain"])[0])


@needs_ffmpeg
def test_a_float_original_is_not_shared_with_a_flac_run(runs, tmp_path):
    out = tmp_path / "again"
    separate(runs / "wav" / "mix.wav", out)
    r = result_of(out)
    assert r["mix"] == {"path": "mix.flac"} and check_result(out / "result.json") == []


def test_pruning_keeps_the_first_separation_and_the_last_steps():
    def edits(n):
        return {"edits": [{"id": i + 1, "previous_stems": [{"name": "a", "path": f"stems/a.e{i}.flac"}]}
                          for i in range(n)]}

    r = edits(4)
    assert rework.prune_history(r) == 2
    assert [e["previous_stems"] is None for e in r["edits"]] == [False, True, True, False]
    assert [e.get("undoable", True) for e in r["edits"]] == [True, False, False, True]
    r = edits(4)
    assert rework.prune_history(r, keep=2) == 1
    r = edits(2)
    assert rework.prune_history(r) == 0, "two changes: the first's parts are the first separation"
    old = rework.UNDO_STEPS
    try:
        rework.UNDO_STEPS = 10
        assert rework.prune_history(edits(4)) == 0, "the setting is read when it runs"
    finally:
        rework.UNDO_STEPS = old


def test_a_change_under_half_a_step_keeps_a_flac_file():
    assert storage.unchanged_below("wav", 1.0) == 1e-6
    assert storage.unchanged_below("flac", 1.0) == pytest.approx(0.5 * STEP)
    assert storage.unchanged_below("flac", 0.5) == pytest.approx(STEP), "a quieter gain, a coarser step"


def test_a_kept_original_is_recognised_by_its_runs_result(tmp_path):
    run = tmp_path / "run"
    run.mkdir()
    (run / "mix.flac").write_bytes(b"x")
    (run / "song.flac").write_bytes(b"x")
    assert storage.kept_original_of(run / "mix.flac") is None, "no result.json"
    (run / "result.json").write_text(json.dumps({"mix": {"path": "mix.flac"}}), encoding="utf-8")
    found = storage.kept_original_of(run / "mix.flac")
    assert found is not None and found[0] == run and found[1]["mix"]["path"] == "mix.flac"
    assert storage.kept_original_of(run / "song.flac") is None, "only the file the run names"
    (run / "result.json").write_text("not json", encoding="utf-8")
    assert storage.kept_original_of(run / "mix.flac") is None


def test_an_original_is_linked_not_copied(tmp_path):
    src = tmp_path / "a.flac"
    src.write_bytes(b"audio")
    assert storage.link_or_copy(src, tmp_path / "b.flac") == "link"
    assert os.path.samefile(src, tmp_path / "b.flac")
    src.unlink()
    assert (tmp_path / "b.flac").read_bytes() == b"audio", "the other name keeps the file"
