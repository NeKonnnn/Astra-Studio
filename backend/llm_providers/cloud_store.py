"""Ключи и настройки облачных LLM, которые администратор сохраняет из UI.

Файл лежит на томе uploads, поэтому ключи переживают пересоздание контейнера.
Полный ключ наружу не отдаётся: UI получает только маску.
Переменная окружения, если она задана, сильнее ключа из UI.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.settings.logging import get_logger

from .secrets import default_env_name_for_provider

logger = get_logger(__name__)

_ID_RE = re.compile(r"^[a-z][a-z0-9-]{0,40}$")

# base_url без хвоста /v1: клиент сам ходит на {base_url}/v1/...
CLOUD_PRESETS: List[Dict[str, Any]] = [
    {
        "id": "openai",
        "title": "OpenAI (GPT)",
        "kind": "openai",
        "base_url": "https://api.openai.com",
        "hint": "Ключ с platform.openai.com",
    },
    {
        "id": "anthropic",
        "title": "Anthropic (Claude)",
        "kind": "anthropic",
        "base_url": "https://api.anthropic.com",
        "hint": "Ключ с console.anthropic.com",
    },
    {
        "id": "deepseek",
        "title": "DeepSeek",
        "kind": "openai-compat",
        "base_url": "https://api.deepseek.com",
        "hint": "Ключ с platform.deepseek.com",
    },
    {
        "id": "kimi",
        "title": "Kimi (Moonshot)",
        "kind": "openai-compat",
        "base_url": "https://api.moonshot.ai",
        "hint": "Ключ с platform.moonshot.ai. Для Китая: https://api.moonshot.cn",
        "alt_base_urls": [
            {"id": "intl", "label": "Международный", "base_url": "https://api.moonshot.ai"},
            {"id": "cn", "label": "Китай", "base_url": "https://api.moonshot.cn"},
        ],
    },
    {
        "id": "qwen",
        "title": "Qwen (DashScope)",
        "kind": "openai-compat",
        "base_url": "https://dashscope-intl.aliyuncs.com/compatible-mode",
        "hint": "Ключ DashScope. Адрес без /v1 — его добавляет сервер.",
        "alt_base_urls": [
            {
                "id": "intl",
                "label": "Международный",
                "base_url": "https://dashscope-intl.aliyuncs.com/compatible-mode",
            },
            {
                "id": "cn",
                "label": "Китай",
                "base_url": "https://dashscope.aliyuncs.com/compatible-mode",
            },
        ],
    },
    {
        "id": "openrouter",
        "title": "OpenRouter",
        "kind": "openrouter",
        "base_url": "https://openrouter.ai/api",
        "hint": "Один ключ на модели разных вендоров",
    },
]

_PRESET_BY_ID = {item["id"]: item for item in CLOUD_PRESETS}


def store_dir() -> Path:
    override = (os.getenv("LLM_CLOUD_STORE_DIR") or "").strip()
    if override:
        return Path(override)
    from backend.voice_assistant.storage import uploads_dir

    return uploads_dir() / "llm_cloud"


def _providers_path() -> Path:
    return store_dir() / "providers.json"


def _keys_path() -> Path:
    return store_dir() / "keys.json"


def _read_json(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        logger.exception("Не удалось прочитать %s", path.name)
        return {}
    return data if isinstance(data, dict) else {}


def _write_json(path: Path, payload: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, ensure_ascii=False, indent=2)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name, suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    try:
        os.chmod(path, 0o600)
    except OSError:
        logger.debug("chmod для %s недоступен", path.name)


def normalize_provider_id(provider_id: str) -> str:
    value = (provider_id or "").strip().lower()
    if not _ID_RE.fullmatch(value):
        raise ValueError("id провайдера: латиница, цифры и дефис, начинается с буквы")
    return value


def normalize_base_url(url: str) -> str:
    value = (url or "").strip().rstrip("/")
    if value.lower().endswith("/v1"):
        value = value[: -len("/v1")].rstrip("/")
    if not value.startswith("http://") and not value.startswith("https://"):
        raise ValueError("Адрес API должен начинаться с http:// или https://")
    return value


def preset_for(provider_id: str) -> Optional[Dict[str, Any]]:
    return _PRESET_BY_ID.get((provider_id or "").strip().lower())


def read_ui_api_key(provider_id: str) -> Optional[str]:
    pid = (provider_id or "").strip()
    if not pid:
        return None
    keys = _read_json(_keys_path()).get("keys")
    if not isinstance(keys, dict):
        return None
    value = keys.get(pid)
    if value is None:
        # id из ENV может быть в другом регистре
        value = keys.get(pid.lower())
    text = str(value or "").strip()
    return text or None


def save_ui_api_key(provider_id: str, api_key: str) -> None:
    pid = normalize_provider_id(provider_id)
    key = (api_key or "").strip()
    if not key:
        raise ValueError("API-ключ пустой")
    data = _read_json(_keys_path())
    keys = data.get("keys")
    if not isinstance(keys, dict):
        keys = {}
    keys[pid] = key
    _write_json(_keys_path(), {"keys": keys})


def delete_ui_api_key(provider_id: str) -> None:
    pid = (provider_id or "").strip().lower()
    data = _read_json(_keys_path())
    keys = data.get("keys")
    if not isinstance(keys, dict) or pid not in keys:
        return
    keys.pop(pid, None)
    _write_json(_keys_path(), {"keys": keys})


def load_saved_providers() -> List[Dict[str, Any]]:
    raw = _read_json(_providers_path()).get("providers")
    if not isinstance(raw, list):
        return []
    items: List[Dict[str, Any]] = []
    for row in raw:
        if isinstance(row, dict) and str(row.get("id") or "").strip():
            items.append(row)
    return items


def _save_providers(items: List[Dict[str, Any]]) -> None:
    _write_json(_providers_path(), {"providers": items})


def provider_config_dict(row: Dict[str, Any]) -> Dict[str, Any]:
    pid = normalize_provider_id(str(row.get("id") or ""))
    preset = preset_for(pid)
    kind = str(row.get("kind") or (preset or {}).get("kind") or "openai-compat").strip()
    base_url = normalize_base_url(
        str(row.get("base_url") or (preset or {}).get("base_url") or "")
    )
    models_raw = row.get("models") or []
    models = [str(item).strip() for item in models_raw if str(item or "").strip()]
    title = str(row.get("title") or (preset or {}).get("title") or pid).strip()
    return {
        "id": pid,
        "kind": kind,
        "base_url": base_url,
        "api_key_env": default_env_name_for_provider(pid),
        "models": models,
        "timeout": 300.0,
        "enabled": bool(row.get("enabled", True)),
        "extra": {
            "cloud_api": True,
            "filter_unhealthy_models": False,
            "title": title,
        },
    }


def upsert_saved_provider(row: Dict[str, Any]) -> Dict[str, Any]:
    config = provider_config_dict(row)
    items = [item for item in load_saved_providers() if str(item.get("id")) != config["id"]]
    items.append(
        {
            "id": config["id"],
            "kind": config["kind"],
            "base_url": config["base_url"],
            "title": config["extra"]["title"],
            "models": config["models"],
            "enabled": config["enabled"],
        }
    )
    items.sort(key=lambda item: str(item.get("id")))
    _save_providers(items)
    return config


def delete_saved_provider(provider_id: str) -> None:
    pid = (provider_id or "").strip().lower()
    items = [item for item in load_saved_providers() if str(item.get("id")) != pid]
    _save_providers(items)
    delete_ui_api_key(pid)


def cloud_provider_configs() -> List[Dict[str, Any]]:
    """Конфиги для реестра: сохранённый провайдер попадает в список только с ключом."""
    from .secrets import read_api_key

    configs: List[Dict[str, Any]] = []
    for row in load_saved_providers():
        try:
            config = provider_config_dict(row)
        except ValueError:
            logger.warning("Пропущен облачный провайдер с некорректной записью")
            continue
        if not config.get("enabled", True):
            continue
        key = read_api_key(
            api_key_env=config.get("api_key_env"),
            provider_id=config["id"],
            provider_kind=config["kind"],
        )
        if not key:
            continue
        configs.append(config)
    return configs
