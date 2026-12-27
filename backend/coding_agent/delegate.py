"""In-process subagent (delegate_task) для coding mode — глубина 1."""

from __future__ import annotations

import asyncio
from typing import Any, Awaitable, Callable, Dict, List, Optional

from backend.coding_agent.tools import FileOverlay
from backend.settings.config import get_settings
from backend.settings.logging import get_logger

log = get_logger(__name__)

CodingEventCallback = Callable[[Dict[str, Any]], Awaitable[None]]


async def run_delegate_task(
    *,
    prompt: str,
    workspace: str,
    model_path: str,
    plan_mode: bool,
    review_mode: bool,
    overlay: Optional[FileOverlay],
    chat_id: Optional[str],
    require_bash_approval: Optional[bool],
    temperature: float,
    max_tokens: int,
    request_extra: Optional[Dict[str, Any]],
    event_callback: Optional[CodingEventCallback],
    delegate_depth: int,
    cancel_event: Optional[asyncio.Event] = None,
    parent_system: Optional[str] = None,
) -> Dict[str, Any]:
    """Запустить короткий coding loop для подзадачи. Нельзя вкладывать delegate."""
    prompt = (prompt or "").strip()
    if not prompt:
        return {"ok": False, "error": "prompt required", "output": "ERROR: prompt required"}
    if plan_mode:
        return {
            "ok": False,
            "error": "delegate_task unavailable in Plan mode",
            "output": "ERROR: delegate_task unavailable in Plan mode",
        }
    if delegate_depth >= 1:
        return {
            "ok": False,
            "error": "Nested delegate_task is not allowed (max depth 1)",
            "output": "ERROR: nested delegate_task is not allowed",
        }

    cfg = get_settings()
    coding = getattr(cfg, "coding_agent", None)
    max_rounds = int(getattr(coding, "delegate_max_rounds", 8) or 8)
    max_rounds = max(1, min(max_rounds, 20))

    from backend.coding_agent.loop import CodingAgentLoop, build_coding_system_prompt

    system = build_coding_system_prompt(
        parent_system,
        workspace=workspace,
        plan_mode=False,
        model_path=model_path,
        review_mode=review_mode,
    )
    system = (
        f"{system}\n\n"
        "You are a coding subagent. Solve ONLY the delegated task. "
        "Do not call delegate_task. Prefer write_file/edit_file for file changes. "
        "When done, stop tools and give a short summary of paths changed."
    )
    messages: List[Dict[str, Any]] = [
        {"role": "system", "content": system},
        {"role": "user", "content": prompt},
    ]

    log.info(
        "coding delegate_task start workspace=%s rounds=%s prompt_len=%s",
        workspace,
        max_rounds,
        len(prompt),
    )
    result = await CodingAgentLoop().run(
        messages=messages,
        model_path=model_path,
        workspace=workspace,
        plan_mode=False,
        review_mode=review_mode,
        temperature=temperature,
        max_tokens=max_tokens,
        request_extra=request_extra,
        event_callback=event_callback,
        max_rounds=max_rounds,
        chat_id=chat_id,
        require_bash_approval=require_bash_approval,
        overlay=overlay,
        cancel_event=cancel_event,
        delegate_depth=delegate_depth + 1,
    )
    summary = (result.content or "").strip() or f"Subagent finished mode={result.mode}"
    output = (
        f"Delegate finished (tools={result.tool_calls_executed}, "
        f"iters={result.iterations}, mode={result.mode}).\n{summary}"
    )
    return {
        "ok": True,
        "output": output,
        "delegate": {
            "mode": result.mode,
            "tool_calls_executed": result.tool_calls_executed,
            "iterations": result.iterations,
            "content": summary,
        },
    }
