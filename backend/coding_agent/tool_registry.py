"""Тонкая обёртка: схемы и dispatch поверх coding tools."""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List, Optional

from backend.coding_agent.tools import (
    FileOverlay,
    execute_coding_tool,
    format_tool_result_for_llm,
    openai_tool_schemas,
)


def coding_tool_schemas(*, extra_tools: Optional[List[Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    tools = list(openai_tool_schemas())
    if extra_tools:
        tools.extend(extra_tools)
    return tools


async def dispatch_coding_tool(
    name: str,
    arguments: Dict[str, Any],
    *,
    workspace: str,
    plan_mode: bool = False,
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
    cancel_event: Optional[asyncio.Event] = None,
) -> Dict[str, Any]:
    return await execute_coding_tool(
        name,
        arguments if isinstance(arguments, dict) else {},
        workspace=workspace,
        plan_mode=plan_mode,
        review_mode=review_mode,
        overlay=overlay,
        cancel_event=cancel_event,
    )


def format_result(raw: Dict[str, Any]) -> str:
    return format_tool_result_for_llm(raw)
