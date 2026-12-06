"""Application configuration loaded from environment variables."""

from __future__ import annotations

import os
from pathlib import Path
from tempfile import gettempdir


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _env_list(name: str, default: list[str]) -> list[str]:
    raw = os.getenv(name)
    if not raw:
        return default
    return [item.strip() for item in raw.split(",") if item.strip()]


class Settings:
    """Centralized runtime settings safe for Cloud free-tier deployments."""

    APP_NAME: str = "KengDown Engine"
    APP_VERSION: str = "1.0.0"

    # Server bind (Hugging Face Spaces uses 7860, Render/Railway inject PORT)
    HOST: str = os.getenv("HOST", "0.0.0.0")
    PORT: int = _env_int("PORT", 7860)

    # Optional access key to lock a public cloud deployment for personal use
    API_ACCESS_KEY: str = os.getenv("API_ACCESS_KEY", "").strip()

    # CORS origins (default "*" so GitHub Pages PWA works out of the box)
    CORS_ORIGINS: list[str] = _env_list("CORS_ORIGINS", ["*"])

    # Temporary download storage & auto-cleanup TTL
    DOWNLOAD_DIR: Path = Path(
        os.getenv("DOWNLOAD_DIR", str(Path(gettempdir()) / "kengdown_jobs"))
    )
    JOB_TTL_SECONDS: int = _env_int("JOB_TTL_SECONDS", 1800)  # 30 minutes
    MAX_CONCURRENT_JOBS: int = _env_int("MAX_CONCURRENT_JOBS", 3)
    MAX_PLAYLIST_ITEMS: int = _env_int("MAX_PLAYLIST_ITEMS", 50)
    HTTP_TIMEOUT_SECONDS: int = _env_int("HTTP_TIMEOUT_SECONDS", 30)

    # Optional server-level cookies.txt path (for self-managed cloud instances)
    SERVER_COOKIES_FILE: str = os.getenv("SERVER_COOKIES_FILE", "").strip()

    # Optional Telegram Bot Token (for bot-accessible files)
    TELEGRAM_BOT_TOKEN: str = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()

    # Repo root for serving the PWA frontend from the same Cloud container
    REPO_ROOT: Path = Path(__file__).resolve().parents[2]


settings = Settings()
settings.DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
