import os
from dataclasses import dataclass, field
from pathlib import Path


def _int(name: str, fallback: int) -> int:
    return int(os.environ.get(name) or fallback)


@dataclass
class Config:
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("LYRICS_AI_DATA_DIR") or "/data"))
    pocketbase_url: str = field(
        default_factory=lambda: (os.environ.get("POCKETBASE_URL") or "http://pocketbase:8090").rstrip("/"))
    # Whisper places lines for unsynced text and writes the draft when there is no text at all.
    # `small` fits a 4 GB GPU; larger cards can use openai/whisper-large-v3-turbo.
    whisper_model: str = field(
        default_factory=lambda: os.environ.get("LYRICS_AI_WHISPER_MODEL") or "openai/whisper-small")
    max_audio_bytes: int = field(default_factory=lambda: _int("LYRICS_AI_MAX_AUDIO_BYTES", 1024**3))
    max_duration: int = field(default_factory=lambda: _int("LYRICS_AI_MAX_DURATION_SECONDS", 1200))
    max_active_jobs: int = field(default_factory=lambda: _int("LYRICS_AI_MAX_ACTIVE_JOBS_PER_USER", 25))
    job_timeout: int = field(default_factory=lambda: _int("LYRICS_AI_JOB_TIMEOUT_SECONDS", 3600))

    @property
    def models_dir(self) -> Path:
        return self.data_dir / "models"

    @property
    def jobs_dir(self) -> Path:
        return self.data_dir / "jobs"
