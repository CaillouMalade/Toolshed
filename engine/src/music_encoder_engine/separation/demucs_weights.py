"""HT Demucs model names, their pinned Hugging Face files, and whether they are cached, without
PyTorch (the model listing reads this to answer in a fraction of a second). The separator itself
is in demucs_separator.py.
"""

from __future__ import annotations

import os

# model name -> (Hugging Face repo, pinned commit, bag definition file, sources)
MODELS = {
    "htdemucs_6s": ("adefossez/HTDemucs-6s", "3c5ee475be622df764938de97e4281a7b07ffa58",
                    "htdemucs_6s.yaml", ["drums", "bass", "other", "vocals", "guitar", "piano"]),
    # A bag of four networks, each fine-tuned for one source; about 4x the compute.
    "htdemucs_ft": ("adefossez/HTDemucs-ft", "d74ac89c3a1e874fc78f152555cf4d8533f06cd4",
                    "htdemucs_ft.yaml", ["drums", "bass", "other", "vocals"]),
}


def weights_cached(model_name: str = "htdemucs_6s") -> bool:
    """True if every file of the model is in the Hugging Face cache at the pinned commit
    (no network), i.e. `load` will not download anything."""
    import yaml
    from huggingface_hub import try_to_load_from_cache

    repo, revision, yaml_name, _ = MODELS[model_name]

    def cached(filename: str) -> str | None:
        path = try_to_load_from_cache(repo, filename, revision=revision)
        return path if isinstance(path, str) and os.path.isfile(path) else None

    bag_path = cached(yaml_name)
    if bag_path is None:
        return False
    with open(bag_path) as fh:
        bag = yaml.safe_load(fh)
    return all(cached(f"{sig}.safetensors") for sig in bag["models"])
