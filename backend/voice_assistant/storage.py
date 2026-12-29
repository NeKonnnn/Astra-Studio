"""Постоянные каталоги образцов голоса внутри тома uploads.

В Docker исходники лежат в /app, а пакет импортируется через симлинк
/app/backend → /app. Path.resolve() уводит parents[2] в корень ФС, поэтому
старый путь /uploads не попадал на bind-mount ./uploads:/app/uploads и
слепки пропадали при рестарте контейнера.
"""

from __future__ import annotations

import os
import shutil
from pathlib import Path

from backend.settings.logging import get_logger

logger = get_logger(__name__)

_LEGACY_PROFILES = Path("/uploads/voice_profiles")
_LEGACY_VOICE_ID = Path("/uploads/voice_id")


def uploads_dir() -> Path:
    override = (os.getenv("UPLOAD_DIR") or "").strip()
    if override:
        return Path(override)

    configured: Path | None = None
    try:
        from backend.settings.config import get_settings

        configured = Path(get_settings().files.upload_dir)
    except Exception:
        configured = None

    docker_uploads = Path("/app/uploads")
    if docker_uploads.is_dir() or (os.getenv("DOCKER_ENV") or "").strip().lower() == "true":
        if configured and (configured.is_dir() or configured == docker_uploads):
            return configured
        return docker_uploads

    if configured and configured.is_dir():
        return configured

    repo_uploads = Path(__file__).resolve().parents[2] / "uploads"
    # После resolve() в Docker parents[2] == "/", а /uploads эфемерный.
    if repo_uploads == Path("/uploads"):
        return docker_uploads
    return repo_uploads


def _migrate_legacy(src: Path, dest: Path) -> None:
    try:
        if not src.is_dir() or src.resolve() == dest.resolve():
            return
    except OSError:
        return
    dest.mkdir(parents=True, exist_ok=True)
    for item in src.iterdir():
        target = dest / item.name
        if target.exists():
            continue
        try:
            shutil.move(str(item), str(target))
            logger.info("[VA] migrated voice data %s -> %s", item, target)
        except OSError:
            logger.warning("[VA] could not migrate %s -> %s", item, target, exc_info=True)


def voice_profiles_root() -> Path:
    env = (os.getenv("VOICE_PROFILES_DIR") or "").strip()
    root = Path(env) if env else uploads_dir() / "voice_profiles"
    _migrate_legacy(_LEGACY_PROFILES, root)
    root.mkdir(parents=True, exist_ok=True)
    return root


def voice_id_root() -> Path:
    env = (os.getenv("VOICE_ID_DIR") or "").strip()
    root = Path(env) if env else uploads_dir() / "voice_id"
    _migrate_legacy(_LEGACY_VOICE_ID, root)
    root.mkdir(parents=True, exist_ok=True)
    return root
