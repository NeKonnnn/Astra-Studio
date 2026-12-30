"""
REST API для работы со списком LLM-провайдеров.

Список провайдеров read-only. Облачные ключи администратор сохраняет
через ``/api/llm-providers/cloud``: полный ключ в ответы не попадает,
наружу уходит только маска. ENV, если задан, сильнее ключа из UI.

Эндпоинты:

- ``GET /api/llm-providers`` — список всех провайдеров с их capabilities,
  health, статусом API-ключа и hint-ом по ENV-переменной.
- ``GET /api/llm-providers/cloud`` — пресеты и сохранённые облачные ключи.
- ``PUT /api/llm-providers/cloud/{provider_id}`` — сохранить ключ (admin).
- ``DELETE /api/llm-providers/cloud/{provider_id}`` — удалить ключ (admin).
- ``POST /api/llm-providers/cloud/{provider_id}/check`` — проверить ключ (admin).
- ``GET /api/llm-providers/{provider_id}`` — detail по одному провайдеру.
- ``GET /api/llm-providers/{provider_id}/models`` — модели конкретного
  провайдера (для UI, чтобы не тянуть объединённый /api/models).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from backend.utils.http_errors import public_error_detail

from backend.auth.jwt_handler import get_current_user
from backend.llm_providers import (
    default_env_name_for_provider,
    get_registry,
    join_model_path,
    reload_registry,
)
from backend.llm_providers.cloud_store import (
    CLOUD_PRESETS,
    delete_saved_provider,
    load_saved_providers,
    normalize_base_url,
    normalize_provider_id,
    preset_for,
    read_ui_api_key,
    save_ui_api_key,
    upsert_saved_provider,
)
from backend.llm_providers.registry import build_registry_debug_snapshot
from backend.llm_providers.secrets import mask_api_key, read_api_key
from backend.routes.models import _is_chat_provider, invalidate_models_available_cache
from backend.settings.logging import get_logger

logger = get_logger(__name__)

router = APIRouter(
    prefix="/api/llm-providers",
    tags=["llm-providers"],
    dependencies=[Depends(get_current_user)],
)


def _hint_for_provider(provider_id: str, provider_kind: str) -> Dict[str, Any]:
    """
    Возвращает hint для UI: какую ENV-переменную выставить, в PowerShell и
    bash формате, требуется ли ключ вообще.
    """
    env_name = default_env_name_for_provider(provider_id)
    required = provider_kind in {"openai", "openrouter", "anthropic"}
    return {
        "env_name": env_name,
        "required": required,
        "powershell": f'$env:{env_name}="<ваш-ключ>"',
        "bash": f'export {env_name}="<ваш-ключ>"',
    }


async def _serialize_provider(provider, *, include_health: bool) -> Dict[str, Any]:
    describe = provider.describe()
    secret_hint = _hint_for_provider(provider.id, provider.kind)
    payload: Dict[str, Any] = {**describe, "secret_hint": secret_hint}
    if include_health:
        try:
            health = await provider.health()
            payload["health"] = {
                "healthy": health.healthy,
                "error": health.error,
                "loaded_models": list(health.loaded_models),
            }
        except Exception as e:
            logger.exception("Ошибка операции")
            payload["health"] = {"healthy": False, "error": public_error_detail(e), "loaded_models": []}
    return payload


@router.get("")
async def list_providers(include_health: bool = False, include_disabled: bool = False):
    """Полный список провайдеров + их health, capabilities, secret-status."""
    try:
        registry = await get_registry()
    except Exception as e:
        logger.exception("list_providers: registry error")
        raise HTTPException(status_code=500, detail=public_error_detail(e)) from e
    providers_out: List[Dict[str, Any]] = []
    for provider in registry.all(include_disabled=include_disabled):
        # Шлюзы RAG-моделей (chat_visible: false) в этот список не попадают:
        if not _is_chat_provider(provider):
            continue
        providers_out.append(
            await _serialize_provider(provider, include_health=include_health)
        )
    return {"default_provider_id": registry.default_id, "providers": providers_out}


class CloudProviderSaveRequest(BaseModel):
    api_key: Optional[str] = Field(default=None, description="Новый ключ. Пусто — оставить сохранённый.")
    base_url: Optional[str] = None
    title: Optional[str] = None
    models: Optional[List[str]] = None
    kind: Optional[str] = None
    enabled: bool = True


def _require_admin(current_user: dict) -> None:
    if not current_user.get("is_admin"):
        raise HTTPException(status_code=403, detail="API-ключи облачных моделей может менять только администратор")


def _env_api_key(provider_id: str, kind: str) -> Optional[str]:
    import os

    name = default_env_name_for_provider(provider_id)
    value = (os.getenv(name) or "").strip()
    if value:
        return value
    if kind in {"openai", "anthropic", "openrouter"}:
        return None
    return None


def _cloud_key_status(provider_id: str, kind: str) -> Dict[str, Any]:
    env_key = _env_api_key(provider_id, kind)
    ui_key = read_ui_api_key(provider_id)
    active = env_key or ui_key
    source = "env" if env_key else ("ui" if ui_key else None)
    return {
        "api_key_set": bool(active),
        "api_key_preview": mask_api_key(active) if active else None,
        "api_key_source": source,
        "api_key_env": default_env_name_for_provider(provider_id),
    }


def _saved_by_id() -> Dict[str, Dict[str, Any]]:
    return {str(row.get("id")): row for row in load_saved_providers()}


def _cloud_entry(provider_id: str, saved: Optional[Dict[str, Any]], preset: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    kind = str((saved or {}).get("kind") or (preset or {}).get("kind") or "openai-compat")
    base_url = str((saved or {}).get("base_url") or (preset or {}).get("base_url") or "")
    title = str((saved or {}).get("title") or (preset or {}).get("title") or provider_id)
    models = (saved or {}).get("models") or []
    status = _cloud_key_status(provider_id, kind)
    return {
        "id": provider_id,
        "title": title,
        "kind": kind,
        "base_url": base_url,
        "hint": (preset or {}).get("hint") or "OpenAI-совместимый API. Адрес без хвоста /v1.",
        "alt_base_urls": (preset or {}).get("alt_base_urls") or [],
        "custom": preset is None,
        "enabled": bool((saved or {}).get("enabled", False)) and status["api_key_set"],
        "models": [str(item) for item in models if str(item or "").strip()],
        **status,
    }


async def _refresh_cloud_runtime() -> None:
    await reload_registry()
    invalidate_models_available_cache()


@router.get("/cloud")
async def list_cloud_providers(current_user: dict = Depends(get_current_user)):
    """Пресеты облачных API и статус ключей. Полный ключ не возвращается."""
    saved = _saved_by_id()
    presets = [_cloud_entry(item["id"], saved.get(item["id"]), item) for item in CLOUD_PRESETS]
    custom = [
        _cloud_entry(pid, row, None)
        for pid, row in saved.items()
        if pid not in {item["id"] for item in CLOUD_PRESETS}
    ]
    return {
        "can_edit": bool(current_user.get("is_admin")),
        "presets": presets,
        "custom": custom,
    }


@router.put("/cloud/{provider_id}")
async def save_cloud_provider(
    provider_id: str,
    body: CloudProviderSaveRequest,
    current_user: dict = Depends(get_current_user),
):
    """Сохраняет ключ и включает облачного провайдера. Только администратор."""
    _require_admin(current_user)
    try:
        pid = normalize_provider_id(provider_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    preset = preset_for(pid)
    saved = _saved_by_id().get(pid)
    if preset is None and saved is None and not (body.base_url or "").strip():
        raise HTTPException(status_code=400, detail="Для своего API укажите адрес")

    base_url = (body.base_url or (saved or {}).get("base_url") or (preset or {}).get("base_url") or "").strip()
    try:
        base_url = normalize_base_url(base_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    new_key = (body.api_key or "").strip()
    if new_key:
        save_ui_api_key(pid, new_key)

    if preset is not None:
        kind = str(preset.get("kind") or "openai-compat")
    else:
        kind = str(body.kind or (saved or {}).get("kind") or "openai-compat").strip()
        if kind not in {"openai-compat", "openai", "anthropic", "openrouter"}:
            raise HTTPException(status_code=400, detail="Неизвестный тип API")
    if not read_api_key(
        api_key_env=default_env_name_for_provider(pid),
        provider_id=pid,
        provider_kind=kind,
    ):
        raise HTTPException(status_code=400, detail="Вставьте API-ключ")

    models = body.models if body.models is not None else (saved or {}).get("models") or []
    title = (body.title or (saved or {}).get("title") or (preset or {}).get("title") or pid).strip()
    try:
        upsert_saved_provider(
            {
                "id": pid,
                "kind": kind,
                "base_url": base_url,
                "title": title,
                "models": models,
                "enabled": body.enabled,
            }
        )
        await _refresh_cloud_runtime()
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Не удалось сохранить облачный провайдер %s", pid)
        raise HTTPException(status_code=500, detail=public_error_detail(exc)) from exc

    return _cloud_entry(pid, _saved_by_id().get(pid), preset)


@router.delete("/cloud/{provider_id}")
async def delete_cloud_provider(provider_id: str, current_user: dict = Depends(get_current_user)):
    """Удаляет ключ из UI и выключает облачного провайдера. Ключ из ENV не трогает."""
    _require_admin(current_user)
    try:
        pid = normalize_provider_id(provider_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    delete_saved_provider(pid)
    try:
        await _refresh_cloud_runtime()
    except Exception as exc:
        logger.exception("Не удалось перезагрузить провайдеры после удаления %s", pid)
        raise HTTPException(status_code=500, detail=public_error_detail(exc)) from exc
    preset = preset_for(pid)
    return _cloud_entry(pid, None, preset) if preset else {"id": pid, "deleted": True}


@router.post("/cloud/{provider_id}/check")
async def check_cloud_provider(provider_id: str, current_user: dict = Depends(get_current_user)):
    """Проверяет ключ запросом списка моделей. Текст ошибки вендора наружу не отдаётся."""
    _require_admin(current_user)
    try:
        pid = normalize_provider_id(provider_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        registry = await get_registry()
    except Exception as exc:
        logger.exception("check_cloud_provider: registry error")
        raise HTTPException(status_code=500, detail=public_error_detail(exc)) from exc
    if not registry.contains(pid):
        raise HTTPException(status_code=404, detail="Сначала сохраните API-ключ")
    provider = registry.get(pid)
    if not provider.has_api_key():
        raise HTTPException(status_code=400, detail="API-ключ не задан")
    try:
        models = await provider.list_models()
    except Exception as exc:
        logger.exception("check_cloud_provider: list_models %s", pid)
        raise HTTPException(status_code=502, detail=public_error_detail(exc)) from exc
    names = [m.model_id for m in models if (m.model_id or "").strip()]
    if not names:
        return {
            "ok": False,
            "model_count": 0,
            "models": [],
            "detail": "Ключ сохранён, но список моделей пуст. Проверьте ключ и адрес API или укажите id модели вручную.",
        }
    return {"ok": True, "model_count": len(names), "models": names[:30]}


@router.get("/debug")
async def get_providers_debug_snapshot():
    """
    Техническая диагностика источников конфигурации провайдеров (без секретов).
    Нужна для расследования случаев, когда в UI виден не тот набор provider-ов.
    """
    try:
        return build_registry_debug_snapshot()
    except Exception as e:
        logger.exception("llm-providers debug error")
        raise HTTPException(status_code=500, detail=public_error_detail(e)) from e


@router.get("/{provider_id}")
async def get_provider(provider_id: str, include_health: bool = False):
    """Detail по одному провайдеру."""
    try:
        registry = await get_registry()
    except Exception as e:
        logger.exception("Ошибка операции")
        raise HTTPException(status_code=500, detail=public_error_detail(e)) from e
    if not registry.contains(provider_id):
        raise HTTPException(
            status_code=404, detail=f"Provider {provider_id!r} не найден"
        )
    provider = registry.get(provider_id)
    return await _serialize_provider(provider, include_health=include_health)


@router.get("/{provider_id}/models")
async def get_provider_models(provider_id: str):
    """Список моделей конкретного провайдера (для селектора в UI)."""
    try:
        registry = await get_registry()
    except Exception as e:
        logger.exception("Ошибка операции")
        raise HTTPException(status_code=500, detail=public_error_detail(e)) from e
    if not registry.contains(provider_id):
        raise HTTPException(
            status_code=404, detail=f"Provider {provider_id!r} не найден"
        )
    provider = registry.get(provider_id)
    try:
        models = await provider.list_models()
    except Exception as e:
        logger.exception("list_models() error")
        raise HTTPException(status_code=502, detail=public_error_detail(e)) from e
    return {
        "provider_id": provider.id,
        "provider_kind": provider.kind,
        "models": [
            {
                "id": m.model_id,
                "path": join_model_path(provider.id, m.model_id),
                "provider_id": provider.id,
                "display_name": m.display_name or m.model_id,
                "extra": m.extra,
            }
            for m in models
        ],
    }
