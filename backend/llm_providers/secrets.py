"""
Управление секретами LLM-провайдеров.

Порядок чтения ключа:

1. ENV: явный ``api_key_env`` или, для openai/anthropic/openrouter,
   ``LLM_PROVIDER_<ID_UPPER>_API_KEY``.
2. Если ENV пуст — ключ, который администратор сохранил в UI
   (файл на томе uploads, полный ключ в ответы API не попадает).

UI в настройках показывает маску и признак, что ключ задан.
"""

from __future__ import annotations

import os
import re
from typing import Optional


_API_KEY_KINDS = {"openai", "anthropic", "openrouter"}


def default_env_name_for_provider(provider_id: str) -> str:
    """``<id>`` → ``LLM_PROVIDER_<ID_UPPER>_API_KEY`` (non-alnum → ``_``)."""
    pid = (provider_id or "").strip().upper()
    pid = re.sub(r"[^A-Z0-9]+", "_", pid).strip("_") or "DEFAULT"
    return f"LLM_PROVIDER_{pid}_API_KEY"


def read_api_key(
    *,
    api_key_env: Optional[str],
    provider_id: str,
    provider_kind: str,
) -> Optional[str]:
    """
    Возвращает API-ключ: сначала ENV, затем ключ из UI.

    - Если задан ``api_key_env`` — читает оттуда.
    - Если kind ∈ external и явного env нет — fallback на
      ``LLM_PROVIDER_<ID>_API_KEY``.
    - Если ENV пуст, берётся ключ, сохранённый администратором в UI.
    """
    name = (api_key_env or "").strip()
    if not name and provider_kind in _API_KEY_KINDS:
        name = default_env_name_for_provider(provider_id)
    if name:
        val = os.getenv(name)
        if val and val.strip():
            return val.strip()
    from .cloud_store import read_ui_api_key

    return read_ui_api_key(provider_id)


def mask_api_key(value: Optional[str]) -> Optional[str]:
    """Маска ``sk-abc...xyz`` для безопасного отображения в UI."""
    if not value:
        return None
    s = value.strip()
    if len(s) <= 8:
        return "***"
    return f"{s[:4]}…{s[-4:]}"


def describe_secret_status(
    *,
    api_key_env: Optional[str],
    provider_id: str,
    provider_kind: str,
) -> dict:
    """
    Диагностика для UI: какой ENV ожидается и выставлен ли он.
    """
    expected_env = (api_key_env or "").strip()
    if not expected_env and provider_kind in _API_KEY_KINDS:
        expected_env = default_env_name_for_provider(provider_id)
    value = os.getenv(expected_env).strip() if expected_env and os.getenv(expected_env) else None
    if not value:
        from .cloud_store import read_ui_api_key

        value = read_ui_api_key(provider_id)
    is_required = provider_kind in _API_KEY_KINDS
    return {
        "api_key_env": expected_env or None,
        "api_key_required": is_required,
        "api_key_set": bool(value),
        "api_key_preview": mask_api_key(value) if value else None,
    }
