"""Интеграция coding agent в chat pipeline."""

from __future__ import annotations

from typing import Any, Awaitable, Callable, Dict, List, Optional

from backend.coding_agent.loop import (
    CodingLoopResult,
    _ensure_model_loaded,
    build_coding_system_prompt,
    get_coding_agent_loop,
)
from backend.coding_agent.workspace import validate_workspace
from backend.llm_providers.routing import thinking_request_extra
from backend.mcp.resolvers import build_chat_messages
from backend.settings.config import get_settings
from backend.settings.logging import get_logger

log = get_logger(__name__)


def coding_agent_enabled() -> bool:
    cfg = get_settings()
    coding = getattr(cfg, "coding_agent", None)
    if coding is None:
        return True
    return bool(getattr(coding, "enabled", True))


async def run_coding_for_chat(
    *,
    user_message: str,
    history: Optional[List[Dict[str, Any]]],
    system_prompt: Optional[str],
    model_path: str,
    workspace_path: str,
    plan_mode: bool = False,
    review_mode: bool = False,
    approved_plan: Optional[str] = None,
    temperature: float = 0.7,
    max_tokens: int = 4096,
    enable_thinking: bool = False,
    emit_event: Optional[Callable[[Dict[str, Any]], Awaitable[None]]] = None,
    max_rounds: Optional[int] = None,
    chat_id: Optional[str] = None,
    require_bash_approval: Optional[bool] = None,
    mcp_tool_ids: Optional[List[str]] = None,
    mcp_user: Optional[dict] = None,
) -> Optional[CodingLoopResult]:
    """
    Точка входа coding agent для Socket.IO / REST.
    Возвращает None только если coding_agent выключен в конфиге.
    """
    if not coding_agent_enabled():
        return None

    validation = validate_workspace(workspace_path)
    if not validation.ok or not validation.path:
        attempted = (workspace_path or "").strip() or "(пусто)"
        msg = validation.error or "Некорректный workspace"
        detail = f"{msg} (путь: {attempted})"
        if emit_event:
            await emit_event({"type": "error", "error": detail})
        return CodingLoopResult(
            content=(
                f"Coding agent: {detail}. "
                "Задайте путь к workspace в проекте (шестерёнка → Coding) "
                "и убедитесь, что папка смонтирована в backend (docker volume)."
            ),
            workspace="",
            plan_mode=plan_mode,
            review_mode=review_mode,
            mode="coding_invalid_workspace",
        )

    if not await _ensure_model_loaded(model_path):
        return CodingLoopResult(
            content="Coding agent: модель недоступна для function calling.",
            workspace=validation.path,
            plan_mode=plan_mode,
            review_mode=review_mode,
            mode="coding_model_unavailable",
        )

    eff_system = build_coding_system_prompt(
        system_prompt,
        workspace=validation.path,
        plan_mode=plan_mode,
        model_path=model_path,
        approved_plan=approved_plan,
        review_mode=review_mode,
    )
    messages = build_chat_messages(
        user_message=user_message,
        history=history,
        system_prompt=eff_system,
    )
    request_extra = thinking_request_extra(bool(enable_thinking))
    coding_cfg = getattr(get_settings(), "coding_agent", None)
    try:
        llm_timeout = int(getattr(coding_cfg, "llm_timeout_sec", 900) or 900)
    except (TypeError, ValueError):
        llm_timeout = 900
    # write_file с полным кодом на локальных малых моделях часто > LLM_SVC_TIMEOUT (300s).
    request_extra = {
        **(request_extra or {}),
        "_http_timeout": max(300, llm_timeout),
    }
    mcp_schemas: List[Dict[str, Any]] = []
    mcp_platform = None
    mcp_context = None
    mcp_name_map: Dict[str, Any] = {}
    if mcp_tool_ids and mcp_user:
        try:
            from backend.coding_agent.mcp_bridge import load_mcp_tools_for_coding

            mcp_schemas, mcp_platform, mcp_context, mcp_name_map = await load_mcp_tools_for_coding(
                mcp_tool_ids,
                user=mcp_user,
                chat_id=chat_id,
            )
            if mcp_schemas:
                log.info(
                    "Coding+MCP: loaded %s MCP tools for chat_id=%s",
                    len(mcp_schemas),
                    chat_id,
                )
        except Exception:
            log.exception("Coding+MCP: failed to load MCP tools")

    loop = get_coding_agent_loop()
    return await loop.run(
        messages=messages,
        model_path=model_path,
        workspace=validation.path,
        plan_mode=plan_mode,
        review_mode=review_mode,
        approved_plan=approved_plan,
        temperature=temperature,
        max_tokens=max(max_tokens, 4096),
        request_extra=request_extra,
        event_callback=emit_event,
        max_rounds=max_rounds,
        chat_id=chat_id,
        require_bash_approval=require_bash_approval,
        extra_tools=mcp_schemas or None,
        mcp_platform=mcp_platform,
        mcp_context=mcp_context,
        mcp_name_map=mcp_name_map or None,
    )
