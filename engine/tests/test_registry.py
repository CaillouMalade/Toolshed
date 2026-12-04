"""Every registered model can be constructed without weights and declares what the pipeline
and the app need (names, sample rate, stems)."""

from music_encoder_engine.separation import DEFAULT_MODEL, MODEL_INFO, REGISTRY, get_separator


def test_registry_entries_construct_and_declare_stems():
    assert DEFAULT_MODEL in REGISTRY
    assert {"htdemucs_6s", "hpss-baseline"} <= set(REGISTRY)  # V1 names stay available
    for name in REGISTRY:
        sep = get_separator(name)
        assert sep.name == name
        assert sep.sample_rate == 44100 and sep.channels == 2
        assert len(sep.sources) >= 2 and len(set(sep.sources)) == len(sep.sources)


def test_model_info_covers_the_registry():
    assert set(MODEL_INFO) == set(REGISTRY)
    for name, info in MODEL_INFO.items():
        assert info["stems"] == get_separator(name).sources
        assert isinstance(info["label"], str) and isinstance(info["licence"], str)
        assert isinstance(info["commercial_use"], bool) and isinstance(info["download_mb"], int)
    assert MODEL_INFO[DEFAULT_MODEL]["default"] is True
    assert sum(1 for i in MODEL_INFO.values() if i["default"]) == 1
