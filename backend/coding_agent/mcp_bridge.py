"""Optional MCP tools inside coding agent loop."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from backend.settings.logging import get_logger

log = get_logger(__name__)


async def load_mcp_tools_for_coding(
    tool_ids: Optional[List[str]],
    *,
    user: Optional[dict],
    chat_id: Optional[str] = None,
) -> Tuple[List[Dict[str, Any]], Optional[Any], Optional[Any], Dict[str, Tuple[str, str]]]:
    """
    Returns (openai_tool_schemas, platform, mcp_context, name_map).
    name_map: qualified_name -> (server_id, raw_tool_name)
    """
    if not tool_ids or not user:
        return [], None, None, {}
    try:
        from backend.mcp.chat_integration import build_mcp_context_from_user
        from backend.mcp.platform import get_mcp_platform
        from backend.mcp.resolvers import parse_mcp_server_ids
        from backend.mcp.tool_adapter import to_openai_tools
    except Exception:
        log.debug("MCP bridge imports failed", exc_info=True)
        return [], None, None, {}

    server_ids = parse_mcp_server_ids(tool_ids)
    if not server_ids:
        return [], None, None, {}

    platform = get_mcp_platform()
    ctx = build_mcp_context_from_user(user, chat_id=chat_id)
    tools = []
    name_map: Dict[str, Tuple[str, str]] = {}
    for sid in server_ids:
        try:
            specs = await platform.list_tools_for_server(sid, ctx)
        except Exception:
            log.exception("coding MCP list_tools failed server=%s", sid)
            continue
        for spec in specs or []:
            qn = getattr(spec, "qualified_name", None) or getattr(spec, "name", None)
            if not qn:
                continue
            tools.append(spec)
            raw = getattr(spec, "name", None) or qn
            name_map[str(qn)] = (str(sid), str(raw))
    if not tools:
        return [], platform, ctx, {}
    return to_openai_tools(tools), platform, ctx, name_map


async def execute_mcp_tool_for_coding(
    *,
    platform: Any,
    mcp_context: Any,
    name_map: Dict[str, Tuple[str, str]],
    tool_name: str,
    arguments: Dict[str, Any],
) -> Dict[str, Any]:
    entry = name_map.get(tool_name)
    if not entry or platform is None or mcp_context is None:
        return {
            "ok": False,
            "error": f"Unknown MCP tool: {tool_name}",
            "output": f"ERROR: Unknown MCP tool: {tool_name}",
        }
    server_id, raw_name = entry
    try:
        # Ephemeral session path used by platform.call_tool_debug
        raw = await platform.call_tool_debug(server_id, raw_name, arguments or {}, mcp_context)
        text = raw if isinstance(raw, str) else str(raw)
        return {
            "ok": True,
            "output": text[:40000],
            "mcp": True,
            "server_id": server_id,
        }
    except Exception as exc:
        log.warning("coding MCP tool failed %s: %s", tool_name, exc)
        return {
            "ok": False,
            "error": str(exc),
            "output": f"ERROR: {exc}",
            "mcp": True,
            "server_id": server_id,
        }
