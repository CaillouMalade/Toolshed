"""CLI contract tests. They use the weightless `hpss-baseline` separator so they run in seconds
without downloading a model; the pipeline and JSON contract are the same for every model."""

import json
import os
import subprocess
import sys

from music_encoder_engine import synth
from music_encoder_engine.contract import check_events, check_result

from .conftest import make_mp4, needs_ffmpeg, write_wav

pytestmark = needs_ffmpeg


def run_cli(*args):
    return subprocess.run([sys.executable, "-m", "music_encoder_engine", *map(str, args)],
                          capture_output=True, text=True, encoding="utf-8", timeout=600)


def test_json_mode_follows_contract(tmp_path):
    band = synth.band_mix(10.0, 44100)
    wav = write_wav(tmp_path / "band.wav", synth.to_stereo(sum(band.values())))
    mp4 = make_mp4(wav, tmp_path / "band.mp4", 10.0)
    out = tmp_path / "out dir with spaces"
    proc = run_cli("process", mp4, "--out", out, "--model", "hpss-baseline", "--json")
    assert proc.returncode == 0, proc.stderr
    lines = proc.stdout.splitlines()
    assert check_events(lines) == []
    final = json.loads(lines[-1])
    assert final["event"] == "done"
    result_path = out / "result.json"
    assert final["result_path"] == str(result_path.resolve())
    assert check_result(result_path) == []
    result = json.loads(result_path.read_text(encoding="utf-8"))
    assert result["separator"]["device"] == "cpu"
    # Ten seconds is under METER_MIN_BARS bars: the meter is there, and null ("unclear").
    assert "meter" in result["description"] and result["description"]["meter"] is None
    # The check accepts a found meter and refuses a malformed one.
    for meter, ok in (({"beats_per_bar": 4, "label": "4/4", "confidence": 0.8, "first_downbeat_s": 0.5}, True),
                      ({"beats_per_bar": 5, "label": "5/4", "confidence": 0.8, "first_downbeat_s": 0.5}, False),
                      ({"beats_per_bar": 3, "label": "3/4", "confidence": 1.5, "first_downbeat_s": 0.5}, False)):
        edited = dict(result, description=dict(result["description"], meter=meter))
        path = out / "edited.json"
        path.write_text(json.dumps(edited), encoding="utf-8")
        assert (check_result(path) == []) is ok, meter
    assert result["separator"]["first_download"] is False  # hpss-baseline has no weights
    assert result["input"]["audio_codec"] == "aac"
    assert {s["name"] for s in result["stems"]} == {"drums", "bass", "other"}


def test_human_mode_prints_lines(tmp_path):
    wav = write_wav(tmp_path / "tone.wav", synth.tone(220.0, 3.0, 44100) * 0.3)
    proc = run_cli("process", wav, "--out", tmp_path / "o", "--model", "hpss-baseline")
    assert proc.returncode == 0, proc.stderr
    assert "%] describe:" in proc.stdout and not proc.stdout.lstrip().startswith("{")


def test_missing_input_ends_with_error_event(tmp_path):
    proc = run_cli("process", tmp_path / "missing.mp4", "--out", tmp_path / "o", "--json")
    assert proc.returncode == 1
    lines = proc.stdout.splitlines()
    assert check_events(lines) == []
    final = json.loads(lines[-1])
    assert final["event"] == "error" and final["error_type"] == "input" and final["stage"] == "decode"


def test_bad_usage_exits_2(tmp_path):
    proc = run_cli("process", tmp_path / "x.wav")  # --out missing
    assert proc.returncode == 2


def test_models_json_lists_every_registered_separator():
    from music_encoder_engine.contract import check_models
    from music_encoder_engine.separation import REGISTRY, default_model

    proc = run_cli("models", "--json")
    assert proc.returncode == 0, proc.stderr
    lines = proc.stdout.splitlines()
    assert len(lines) == 1, "stdout must be exactly one JSON line"
    listing = json.loads(lines[0])
    assert check_models(listing) == []
    assert {m["name"] for m in listing["models"]} == set(REGISTRY)
    default = default_model("auto")  # depends on whether this machine has CUDA
    assert listing["default"] == default and listing["models"][0]["name"] == default
    by_name = {m["name"]: m for m in listing["models"]}
    assert by_name["hpss-baseline"]["development_only"] is True
    assert by_name["hpss-baseline"]["sources"] == ["drums", "bass", "other"]
    assert by_name[default]["development_only"] is False
    assert by_name["bs_roformer_sw"]["label"] and by_name["bs_roformer_sw"]["download_mb"] == 699
    assert all(m.get("licence") for m in listing["models"]), "every model carries its licence note"
    assert all(m["downloaded"] in (True, False, None) for m in listing["models"])
    assert by_name["hpss-baseline"]["downloaded"] is True, "no weights: nothing to download"


def test_models_plain_text():
    from music_encoder_engine.separation import default_model

    proc = run_cli("models")
    assert proc.returncode == 0, proc.stderr
    six = "drums, bass, other, vocals, guitar, piano"
    for name in ("bs_roformer_sw", "htdemucs_6s"):
        tag = " (default)" if name == default_model("auto") else ""
        assert f"{name}{tag}: {six}" in proc.stdout
    assert "hpss-baseline (development only)" in proc.stdout


def test_models_default_follows_the_machine(monkeypatch):
    """With CUDA the default is bs_roformer_sw; without it htdemucs_6s, with a note saying why."""
    from music_encoder_engine import cli
    from music_encoder_engine.contract import check_models

    monkeypatch.setattr(cli, "cuda_available", lambda: True)
    with_gpu = cli.list_models()
    assert check_models(with_gpu) == []
    assert with_gpu["default"] == "bs_roformer_sw" and with_gpu["models"][0]["name"] == "bs_roformer_sw"
    assert with_gpu["accelerator"] == "cuda" and "note" not in with_gpu
    # What a run forced onto the processor uses by default, whatever the machine has.
    assert with_gpu["default_cpu"] == "htdemucs_6s"

    monkeypatch.setattr(cli, "cuda_available", lambda: False)
    monkeypatch.setattr(cli, "mps_available", lambda: False)  # a machine with no GPU at all, also on a Mac
    without = cli.list_models()
    assert check_models(without) == []
    assert without["default"] == "htdemucs_6s" and without["models"][0]["name"] == "htdemucs_6s"
    assert [m["name"] for m in without["models"] if m["default"]] == ["htdemucs_6s"]
    assert without["accelerator"] is None and without["default_cpu"] == "htdemucs_6s"
    assert check_models({**without, "default_cpu": "nope"}) != []
    assert "HT Demucs" in without["note"] and "BS-RoFormer SW" in without["note"]
    assert {m["name"] for m in without["models"]} == {m["name"] for m in with_gpu["models"]}
    assert check_models({**without, "accelerator": "rocm"}) != [] and check_models({**without, "note": 3}) != []


def test_a_broken_separator_is_still_listed(monkeypatch):
    from music_encoder_engine import cli
    from music_encoder_engine.contract import check_models

    def broken():
        raise RuntimeError("weights file missing")

    # cli imports the registry lazily (so that `resolve` does not load PyTorch): patch it at its source.
    from music_encoder_engine.separation import REGISTRY

    monkeypatch.setitem(REGISTRY, "broken-model", broken)
    listing = cli.list_models()
    assert check_models(listing) == []
    entry = {m["name"]: m for m in listing["models"]}["broken-model"]
    assert entry["sources"] is None and "weights file missing" in entry["problem"]


def test_models_carry_optional_display_fields_when_the_engine_has_them(monkeypatch):
    from music_encoder_engine import cli, separation
    from music_encoder_engine.contract import check_models

    assert all("label" not in m for m in cli.list_models()["models"]) or hasattr(separation, "MODEL_INFO")
    monkeypatch.setattr(separation, "MODEL_INFO", {
        "htdemucs_6s": {"label": "HT Demucs 6-stem", "download_mb": 53, "licence": "Non-commercial.",
                        "for_users": True, "stems": ["ignored"]},
        "hpss-baseline": {"label": 7, "download_mb": True, "for_users": False},  # wrong types are dropped
    }, raising=False)
    listing = cli.list_models()
    assert check_models(listing) == []
    by_name = {m["name"]: m for m in listing["models"]}
    assert by_name["htdemucs_6s"]["label"] == "HT Demucs 6-stem"
    assert by_name["htdemucs_6s"]["download_mb"] == 53 and by_name["htdemucs_6s"]["licence"] == "Non-commercial."
    assert by_name["htdemucs_6s"]["sources"][0] == "drums", "stems still come from the separator itself"
    assert "label" not in by_name["hpss-baseline"] and "download_mb" not in by_name["hpss-baseline"]
    assert by_name["hpss-baseline"]["development_only"] is True
    assert check_models({**listing, "models": [{**listing["models"][0], "label": 3}]}) != []


def test_human_mode_survives_a_file_name_the_console_code_page_cannot_show(tmp_path):
    """Human mode redirected to a pipe uses the Windows code page; a name outside it must not
    end the run with an encoding error."""
    wav = write_wav(tmp_path / "\u66f2 \u03bc.wav", synth.tone(220.0, 2.0, 44100) * 0.3)
    proc = subprocess.run([sys.executable, "-m", "music_encoder_engine", "process", str(wav), "--out",
                           str(tmp_path / "o"), "--model", "hpss-baseline"],
                          capture_output=True, timeout=600, env={**os.environ, "PYTHONIOENCODING": "cp1252"})
    assert proc.returncode == 0, proc.stderr.decode("utf-8", "replace")
    assert b"Processing " in proc.stdout and (tmp_path / "o" / "result.json").is_file()


def test_cpu_runs_hide_the_gpu_from_torch(tmp_path):
    """--device cpu must not create a CUDA context (and so works with a broken GPU driver)."""
    wav = write_wav(tmp_path / "tone.wav", synth.tone(220.0, 2.0, 44100) * 0.3)
    code = ("import sys, os\nfrom music_encoder_engine.cli import main\nrc = main(sys.argv[1:])\n"
            "import torch\nprint('CUDA', torch.cuda.is_available(), repr(os.environ.get('CUDA_VISIBLE_DEVICES')), "
            "file=sys.stderr)\nsys.exit(rc)")
    proc = subprocess.run([sys.executable, "-c", code, "process", str(wav), "--out", str(tmp_path / "o"),
                           "--model", "hpss-baseline", "--device", "cpu", "--json"],
                          capture_output=True, text=True, encoding="utf-8", timeout=600)
    assert proc.returncode == 0, proc.stderr
    assert "CUDA False '-1'" in proc.stderr


def test_a_silent_track_is_described_without_breaking_the_contract(tmp_path):
    """Digital silence: every energy share is 0 (there is nothing to share), the rest still holds."""
    import numpy as np

    wav = write_wav(tmp_path / "silence.wav", np.zeros((2, 3 * 44100), np.float32))
    out = tmp_path / "o"
    proc = run_cli("process", wav, "--out", out, "--model", "hpss-baseline", "--json")
    assert proc.returncode == 0, proc.stderr
    assert check_events(proc.stdout.splitlines()) == [] and check_result(out / "result.json") == []
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    assert all(s["energy_share"] == 0 and s["rms_dbfs"] == -120.0 and not s["present"] for s in result["stems"])
    assert result["description"]["key"] is None and result["description"]["tempo_bpm"] is None


def test_models_say_which_weights_are_not_downloaded(tmp_path):
    """With empty caches every model with weights would download them first (cycle 4)."""
    import os

    env = {**os.environ, "MUSIC_ENCODER_CACHE": str(tmp_path / "cache"), "HF_HOME": str(tmp_path / "hf")}
    env.pop("HF_HUB_CACHE", None)
    proc = subprocess.run([sys.executable, "-m", "music_encoder_engine", "models", "--json"], capture_output=True,
                          text=True, encoding="utf-8", timeout=600, env=env)
    assert proc.returncode == 0, proc.stderr
    by_name = {m["name"]: m for m in json.loads(proc.stdout)["models"]}
    for name in ("bs_roformer_sw", "melband_guitar", "htdemucs_6s", "htdemucs_ft"):
        assert by_name[name]["downloaded"] is False, name
    assert by_name["hpss-baseline"]["downloaded"] is True


def test_the_harmless_torch_sdp_kernel_warning_is_silenced_and_others_are_not():
    """v0.3.2: torch's deprecation notice for the vendored attention's sdp_kernel() alarmed users
    in the app's log; it is harmless, so it is not shown. Every other warning still is."""
    import warnings

    from music_encoder_engine.cli import quiet_harmless_warnings

    with warnings.catch_warnings(record=True) as seen:
        quiet_harmless_warnings()
        warnings.warn("`torch.backends.cuda.sdp_kernel()` is deprecated. In the future, this context manager "
                      "will be removed. Please see `torch.nn.attention.sdpa_kernel()` for the new context manager, "
                      "with updated signature.", FutureWarning)
        warnings.warn("something else is deprecated", FutureWarning)
    assert [str(w.message) for w in seen] == ["something else is deprecated"]


def test_the_catalogue_matches_the_separators():
    """`models` lists the separators from CATALOG without constructing them (no PyTorch):
    every registered one must be in it, with what the separator itself says."""
    from music_encoder_engine.separation import CATALOG, REGISTRY

    assert set(CATALOG) == set(REGISTRY)
    for name, make in REGISTRY.items():
        separator = make()
        known = CATALOG[name]
        assert known["sources"] == list(separator.sources), name
        assert known["uses_accelerator"] == bool(separator.uses_accelerator), name
        assert known["development_only"] == bool(getattr(separator, "development_only", False)), name
        assert known["description"] == str(getattr(separator, "description", "") or ""), name


def test_models_never_imports_pytorch():
    code = ("import sys; from music_encoder_engine import cli; cli.list_models(); "
            "print('torch' in sys.modules, 'numpy' in sys.modules)")
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.split()[0] == "False"


def test_the_quick_cuda_check_agrees_with_pytorch():
    import torch

    from music_encoder_engine.separation import _torch_cuda_build, cuda_available_quick, mps_available, mps_available_quick

    assert cuda_available_quick() == torch.cuda.is_available()
    assert _torch_cuda_build() == torch.version.cuda
    assert mps_available_quick() == mps_available()
