"""Where the model weights live and whether they are all there. No machine-learning imports:
the API process reads this without loading torch."""

import json
import os
import shutil
from pathlib import Path

from .config import Config

MANIFEST = "installed.json"

SEPARATOR_MODELS = (
    "mel_band_roformer_kim_ft2_bleedless_unwa.ckpt",
    "mel_band_roformer_karaoke_becruily.ckpt",
    "dereverb_mel_band_roformer_less_aggressive_anvuew_sdr_18.8050.ckpt",
)

WHISPER_BYTES = {
    "openai/whisper-small": 970_000_000,
    "openai/whisper-medium": 3_060_000_000,
    "openai/whisper-large-v3-turbo": 1_620_000_000,
}

# (key, label shown to the admin, approximate size)
STEPS = (
    ("separator", "Vocal separation models", 3_600_000_000),
    ("singing", "Singing alignment model", 57_000_000),
    ("mms", "Multilingual alignment model", 1_200_000_000),
    ("whisper", "Speech recognition model", None),
)


def step_size(config: Config, key: str) -> int:
    if key == "whisper":
        return WHISPER_BYTES.get(config.whisper_model, 2_000_000_000)
    return next(size for step, _, size in STEPS if step == key)


def total_size(config: Config) -> int:
    return sum(step_size(config, key) for key, _, _ in STEPS)


def environment(config: Config, offline: bool) -> dict[str, str]:
    """Keeps every library's cache inside the models folder. Jobs run offline, so nothing is
    ever downloaded unless an administrator asked for it."""
    root = config.models_dir
    env = {
        **os.environ,
        "HF_HOME": str(root / "huggingface"),
        "TORCH_HOME": str(root / "torch"),
        "LYRICS_AI_DATA_DIR": str(config.data_dir),
        "LYRICS_AI_WHISPER_MODEL": config.whisper_model,
        "HF_HUB_DISABLE_TELEMETRY": "1",
        "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
    }
    env.pop("HF_HUB_OFFLINE", None)
    env.pop("TRANSFORMERS_OFFLINE", None)
    if offline:
        env["HF_HUB_OFFLINE"] = env["TRANSFORMERS_OFFLINE"] = "1"
    return env


def read_manifest(config: Config) -> dict | None:
    try:
        return json.loads((config.models_dir / MANIFEST).read_text())
    except (OSError, ValueError):
        return None


def is_installed(config: Config) -> bool:
    manifest = read_manifest(config)
    if not manifest or manifest.get("whisper_model") != config.whisper_model:
        return False
    return all((config.models_dir / name).is_file() for name in manifest.get("files", []))


def downloaded_bytes(config: Config) -> int:
    total = 0
    for folder, _, files in os.walk(config.models_dir):
        for name in files:
            path = Path(folder) / name
            if not path.is_symlink():
                try:
                    total += path.stat().st_size
                except OSError:
                    pass  # renamed while we were counting
    return total


def remove(config: Config) -> None:
    shutil.rmtree(config.models_dir, ignore_errors=True)
