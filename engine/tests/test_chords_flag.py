"""Chords v3 behind its flag (docs/ideas/CHORDS_PROTOTYPE.md).

Off (`chords --no-v3`, MUSIC_ENCODER_CHORDS_V3=0; the default until 0.5.0-beta.1), `chords` must
write what chords v2 wrote, byte for byte: the reference is a frozen copy of v0.4.1's chords.py
(`chords_v2_reference.py`). On (the default since 0.5.0-beta.1, or `chords --v3`), the file says
so. Stored results from both versions must mix: a song found with v2 and found again with v3,
with the user's fixes and a pasted sheet beside it.

Generated songs only (`testsignals`): never real songs.
"""

from __future__ import annotations

import io
import json
import shutil
import types
from pathlib import Path

import pytest

from music_encoder_engine import cli
from music_encoder_engine.playalong import checks, common
from music_encoder_engine.playalong import chords as ch
from music_encoder_engine.playalong import testsignals as ts

from . import chords_v2_reference as v2

FROZEN_CLOCK = types.SimpleNamespace(perf_counter=lambda: 0.0)  # `timings` is the only thing that varies


def reporter():
    return common.make_reporter(io.StringIO(), True)


def outputs(run: Path) -> dict[str, bytes]:
    """The files `chords` writes (chords.json, and sections.json it refreshes)."""
    return {name: (run / "playalong" / name).read_bytes() for name in ("chords.json", "sections.json")
            if (run / "playalong" / name).is_file()}


def songs():
    walk = ts.walking_song(3, duration=20.0, style="walk")  # a bass that moves: v3 would differ
    roots = ts.chord_song(7, duration=14.0)  # a bass on the roots
    alone = ts.walking_song(2, duration=12.0, style="arp", voice=False)
    alone.parts = {"bass": alone.parts["bass"], "drums": alone.parts["drums"]}  # no other harmonic part
    return {"walk": walk, "roots": roots, "bass-alone": alone}


@pytest.mark.parametrize("name", ["walk", "roots", "bass-alone"])
def test_off_is_v2_byte_for_byte(tmp_path, monkeypatch, name):
    run = ts.write_run(songs()[name], tmp_path / "run")
    monkeypatch.setattr(v2, "time", FROZEN_CLOCK)
    monkeypatch.setattr(ch, "time", FROZEN_CLOCK)
    monkeypatch.setattr(ch, "HEAR_WITHOUT_BASS", False)  # as with MUSIC_ENCODER_CHORDS_V3=0
    runs = {k: Path(shutil.copytree(run, tmp_path / k)) for k in ("v2", "default", "off")}
    v2.run_chords(runs["v2"], reporter())
    ch.run_chords(runs["default"], reporter())
    ch.run_chords(runs["off"], reporter(), v3=False)
    want = outputs(runs["v2"])
    assert set(want) == {"chords.json", "sections.json"}
    assert outputs(runs["default"]) == want
    assert outputs(runs["off"]) == want
    out = json.loads(want["chords.json"])
    assert out["method"] == "chroma-templates-hmm/2" and "harmony_without_bass" not in out


def test_the_command_line_switch(tmp_path, monkeypatch):
    run = ts.write_run(ts.walking_song(1, duration=16.0, style="arp"), tmp_path / "run")
    monkeypatch.setattr(ch, "time", FROZEN_CLOCK)
    assert cli.main(["chords", str(run), "--no-v3"]) == 0
    off = (run / "playalong" / "chords.json").read_bytes()
    assert json.loads(off)["method"] == "chroma-templates-hmm/2"
    assert cli.main(["chords", str(run), "--v3"]) == 0
    on = (run / "playalong" / "chords.json").read_bytes()
    assert json.loads(on)["method"] == "chroma-templates-hmm/3"
    assert json.loads(on)["harmony_without_bass"] is True and json.loads(on)["bass_trust"] == ch.MIN_TRUST
    monkeypatch.setattr(ch, "HEAR_WITHOUT_BASS", True)  # the default since 0.5.0-beta.1
    assert cli.main(["chords", str(run)]) == 0
    assert (run / "playalong" / "chords.json").read_bytes() == on
    assert cli.main(["chords", str(run), "--no-v3"]) == 0  # and back: the same file as the first time
    assert (run / "playalong" / "chords.json").read_bytes() == off


def test_old_and_new_results_mix(tmp_path):
    """A song whose chords were found with v2 keeps them until the chords are found again; then
    v3 replaces chords.json only. The user's fixes (chord-edits.json, written by the app) and a
    pasted sheet (chord-sheet.json) are left as they are and still fit the new line."""
    song = ts.walking_song(4, duration=20.0, style="runs")
    run = ts.write_run(song, tmp_path / "run")
    pa = run / "playalong"
    v2.run_chords(run, reporter())  # found before the flag existed
    old = json.loads((pa / "chords.json").read_text(encoding="utf-8"))
    edits = {"schema_version": 1, "kind": "chord_edits", "use": "audio",
             "edits": [{"start": 2.0, "end": 4.0, "root": 9, "quality": "min", "label": "Am"}]}
    (pa / "chord-edits.json").write_text(json.dumps(edits), encoding="utf-8")
    from music_encoder_engine.playalong.sheet import run_sheet

    sheet = tmp_path / "sheet.txt"
    sheet.write_text("C  F  G  C", encoding="utf-8")
    run_sheet(run, sheet, reporter())
    sheet_before = (pa / "chord-sheet.json").read_bytes()

    ch.run_chords(run, reporter(), v3=True)  # "Find the chords" again, with the flag on
    new = json.loads((pa / "chords.json").read_text(encoding="utf-8"))
    assert new["method"] == "chroma-templates-hmm/3" and old["method"] == "chroma-templates-hmm/2"
    for result in (old, new):
        assert checks.check_chords(result) == []
        assert result["beats"] == old["beats"]  # the run's own beats in both (the cached beats.json)
        assert result["schema_version"] == 1 and result["kind"] == "chords"
    assert json.loads((pa / "chord-edits.json").read_text(encoding="utf-8")) == edits  # never touched
    assert (pa / "chord-sheet.json").read_bytes() == sheet_before
    sections = json.loads((pa / "sections.json").read_text(encoding="utf-8"))
    assert sections["kind"] == "sections"
    # The new line still covers the song from start to end, so an edit at 2 to 4 s replaces part of it.
    assert new["chords"][0]["start"] <= 2.0 and new["chords"][-1]["end"] >= 4.0
    # Found again with the flag off (--no-v3): v2's file again.
    ch.run_chords(run, reporter(), v3=False)
    again = json.loads((pa / "chords.json").read_text(encoding="utf-8"))
    assert again["chords"] == old["chords"] and "bass_trust" not in again


def test_v3_with_the_chord_model_and_never_a_download_unasked(tmp_path, monkeypatch):
    """v3 never fetches the chord model by itself; asked for, the model's scores are added to
    v3's as to v2's (method .../3+chordnet). The model is stubbed: no download in tests."""
    import numpy as np

    from music_encoder_engine.playalong import chordmodel as cm
    from music_encoder_engine.playalong.vendor import chordnet as cn

    run = ts.write_run(ts.walking_song(5, duration=16.0, style="fifths"), tmp_path / "run")

    def no_download(progress=None):
        raise AssertionError("the chord model was loaded without being asked for")

    monkeypatch.setattr(cm, "load", no_download)
    plain = json.loads(ch.run_chords(run, reporter(), v3=True).read_text(encoding="utf-8"))
    assert plain["model"] is None and plain["method"] == "chroma-templates-hmm/3"
    monkeypatch.setattr(cm, "load", lambda progress=None: (None, 0.0, 1.0))
    monkeypatch.setattr(cm, "frame_probabilities",
                        lambda y, model, mean, std: (np.full((int(len(y) / 2048) + 1, cn.N_INDEX + 1), 1 / 170), 2048 / 22050))
    out = json.loads(ch.run_chords(run, reporter(), model="chordnet", v3=True).read_text(encoding="utf-8"))
    assert checks.check_chords(out) == []
    assert out["method"] == "chroma-templates-hmm/3+chordnet" and out["model"]["name"] == cm.NAME
    assert out["harmony_without_bass"] is True
    assert [c["label"] for c in out["chords"]] == [c["label"] for c in plain["chords"]]  # a flat model changes nothing


# --- the switch itself, without audio (fast; `pytest tests/test_chords_flag.py -k switch`) -------

def test_the_switch_is_on_by_default_and_the_environment_turns_it_off():
    """On since 0.5.0-beta.1 (it was off in the prototype); MUSIC_ENCODER_CHORDS_V3=0 is the way
    back to v2 for every run, `chords --no-v3` for one."""
    import inspect

    assert ch.v3_by_default({}) is True
    for off in ("0", "off", "false", " NO "):
        assert ch.v3_by_default({ch.V3_ENV: off}) is False, off
    assert ch.v3_by_default({ch.V3_ENV: "1"}) is True
    assert inspect.signature(ch.run_chords).parameters["v3"].default is None  # None: the module's default
    assert ch.METHOD == "chroma-templates-hmm/2" and ch.METHOD_V3 == "chroma-templates-hmm/3"


def test_the_switch_on_the_command_line_parser():
    parser = cli.build_parser(with_models=False)
    assert parser.parse_args(["chords", "runs/x"]).v3 is None  # the engine's default (on)
    assert parser.parse_args(["chords", "runs/x", "--v3"]).v3 is True
    assert parser.parse_args(["chords", "runs/x", "--no-v3"]).v3 is False
    both = parser.parse_args(["chords", "runs/x", "--v3", "--model", "chordnet", "--json"])
    assert both.v3 is True and both.model == "chordnet" and both.json is True
    assert parser.parse_args(["tab", "runs/x", "--part", "bass"]).command == "tab"  # other commands untouched


@pytest.mark.parametrize("argv, v3", [([], None), (["--v3"], True), (["--no-v3"], False)])
def test_the_switch_reaches_the_engine(tmp_path, monkeypatch, argv, v3):
    seen = {}

    def fake_run_chords(run_dir, reporter, model="none", v3=None):
        seen.update(run_dir=run_dir, model=model, v3=v3)
        path = tmp_path / "chords.json"
        path.write_text("{}", encoding="utf-8")
        return path

    monkeypatch.setattr(ch, "run_chords", fake_run_chords)
    assert cli.main(["chords", str(tmp_path), *argv]) == 0
    assert seen == {"run_dir": tmp_path, "model": "none", "v3": v3}


def test_a_pasted_sheet_ignores_the_switch(tmp_path, monkeypatch):
    """`chords --sheet` lines a sheet up with the song; v3 is about recognising, not lining up."""
    from music_encoder_engine.playalong import sheet

    seen = {}

    def fake_run_sheet(run_dir, text, reporter):
        seen["sheet"] = text
        path = tmp_path / "chord-sheet.json"
        path.write_text("{}", encoding="utf-8")
        return path

    monkeypatch.setattr(sheet, "run_sheet", fake_run_sheet)
    monkeypatch.setattr(ch, "run_chords", lambda *a, **k: pytest.fail("the recogniser ran for a sheet"))
    assert cli.main(["chords", str(tmp_path), "--sheet", str(tmp_path / "s.txt"), "--v3"]) == 0
    assert seen["sheet"] == tmp_path / "s.txt"
