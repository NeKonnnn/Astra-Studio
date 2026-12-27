"""Исполнение одного раунда tool_calls coding-агента."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Optional, Set

from backend.coding_agent.run_cancel import is_cancelled
from backend.coding_agent.tool_registry import dispatch_coding_tool, format_result
from backend.coding_agent.tools import FileOverlay
from backend.coding_agent.turn_policy import (
    DELETE_TOOLS,
    MKDIR_BASH_RE,
    MUTATING_TOOLS,
    ORIENT_TOOLS,
    READONLY_TOOLS,
    WRITE_TOOLS,
    mutation_note_from_raw,
)
from backend.settings.logging import get_logger

log = get_logger(__name__)

CodingEventCallback = Callable[[Dict[str, Any]], Awaitable[None]]
_FILE_CHANGE_CONTENT_LIMIT = 200_000


@dataclass
class ToolRoundState:
    workspace: str
    plan_mode: bool
    review_mode: bool
    wants_write: bool
    wants_delete: bool
    multi_file_project: bool
    chat_id: Optional[str]
    bash_broker: Any
    mcp_names: Set[str]
    mcp_platform: Any = None
    mcp_context: Any = None
    mcp_name_map: Optional[Dict[str, Any]] = None
    overlay: Optional[FileOverlay] = None
    event_callback: Optional[CodingEventCallback] = None
    cancel_event: Optional[asyncio.Event] = None
    get_workspace_seen: bool = False
    written_paths: Set[str] = field(default_factory=set)
    duplicate_write_hits: int = 0
    mutation_notes: List[Dict[str, Any]] = field(default_factory=list)
    tool_calls_executed: int = 0
    write_tools_executed: int = 0
    delete_tools_executed: int = 0
    active_plan: Optional[str] = None
    model_path: str = ""
    temperature: float = 0.7
    max_tokens: int = 4096
    request_extra: Optional[Dict[str, Any]] = None
    require_bash_approval: Optional[bool] = None
    delegate_depth: int = 0


@dataclass
class ToolRoundResult:
    tool_messages: List[Dict[str, Any]]
    mkdir_without_write: bool = False
    round_only_orient: bool = True
    round_duplicate_write: bool = False
    ask_user: Optional[Dict[str, Any]] = None
    cancelled: bool = False


async def _emit(callback: Optional[CodingEventCallback], payload: Dict[str, Any]) -> None:
    if not callback:
        return
    from backend.mcp.tool_labels import attach_display_labels

    event = dict(payload or {})
    et = str(event.get("type") or "")
    if et in ("mcp_tool_start", "mcp_tool_end"):
        attach_display_labels(
            event,
            success=event.get("success") if et == "mcp_tool_end" else None,
        )
    await callback(event)
    if et == "mcp_tool_start":
        await asyncio.sleep(0)


async def _await_bash_approval_if_needed(
    *,
    tool_name: str,
    arguments: Dict[str, Any],
    workspace: str,
    chat_id: Optional[str],
    broker,
    event_callback: Optional[CodingEventCallback],
) -> Optional[Dict[str, Any]]:
    if tool_name != "bash" or broker is None:
        return None
    command = str((arguments or {}).get("command") or "").strip()
    if not command:
        return None
    decision = await broker.request(
        command=command,
        workspace=workspace,
        chat_id=chat_id,
        emit=event_callback,
    )
    if decision == "deny":
        return {
            "ok": False,
            "error": "User denied bash command",
            "output": "ERROR: User denied bash command",
            "denied": True,
        }
    return None


async def _emit_pending_from_raw(
    callback: Optional[CodingEventCallback],
    raw: Optional[Dict[str, Any]],
    *,
    workspace: str,
) -> None:
    if not raw or not raw.get("staged"):
        return
    files = raw.get("staged_files")
    if isinstance(files, list) and files:
        for item in files:
            if not isinstance(item, dict) or not item.get("path"):
                continue
            await _emit(
                callback,
                {
                    "type": "pending_change",
                    "workspace": workspace,
                    "path": item.get("path"),
                    "action": item.get("action") or "write",
                    "content": item.get("content"),
                    "old_content": item.get("old_content"),
                    "diff": item.get("diff"),
                    "timestamp": time.time(),
                },
            )
        return
    path = raw.get("path")
    if not path:
        return
    await _emit(
        callback,
        {
            "type": "pending_change",
            "workspace": workspace,
            "path": path,
            "action": raw.get("action") or "write",
            "content": raw.get("content"),
            "old_content": raw.get("old_content"),
            "diff": raw.get("diff"),
            "timestamp": time.time(),
        },
    )


async def _emit_file_change_from_raw(
    callback: Optional[CodingEventCallback],
    raw: Optional[Dict[str, Any]],
    *,
    workspace: str,
    tool: str,
) -> None:
    if not raw or not raw.get("ok"):
        return
    entries: List[Dict[str, Any]] = []
    if isinstance(raw.get("staged_files"), list) and raw["staged_files"]:
        for item in raw["staged_files"]:
            if isinstance(item, dict) and item.get("path"):
                entries.append(item)
    elif raw.get("path"):
        entries.append(raw)
    elif isinstance(raw.get("paths"), list):
        for p in raw["paths"]:
            if p:
                entries.append({"path": p, "action": raw.get("action") or tool})

    for item in entries:
        path = str(item.get("path") or "").strip()
        if not path:
            continue
        content = item.get("content")
        if content is None and tool == "write_file" and isinstance(raw.get("content"), str):
            content = raw.get("content")
        content_s = None if content is None else str(content)
        if content_s is not None and len(content_s) > _FILE_CHANGE_CONTENT_LIMIT:
            content_s = content_s[:_FILE_CHANGE_CONTENT_LIMIT]
        await _emit(
            callback,
            {
                "type": "file_change",
                "workspace": workspace,
                "path": path,
                "tool": tool,
                "action": item.get("action") or raw.get("action") or tool,
                "created": bool(item.get("created", raw.get("created"))),
                "changed": bool(item.get("changed", raw.get("changed", True))),
                "staged": bool(raw.get("staged") or item.get("staged")),
                "content": content_s,
                "old_content": item.get("old_content", raw.get("old_content")),
                "diff": item.get("diff", raw.get("diff")),
                "lines_added": item.get("lines_added", raw.get("lines_added")),
                "lines_removed": item.get("lines_removed", raw.get("lines_removed")),
                "timestamp": time.time(),
            },
        )


def _call_id(tc: Any, base: int, idx: int) -> str:
    return str(getattr(tc, "id", None) or f"coding-{base + idx}-{tc.name}")


def _norm_path(path: Any) -> str:
    return str(path or "").replace("\\", "/").strip()


async def _execute_one_tool(
    tc: Any,
    *,
    state: ToolRoundState,
    call_id: str,
) -> Dict[str, Any]:
    """Возвращает dict с content/success/raw/preview и флагами побочных эффектов."""
    out: Dict[str, Any] = {
        "content": "",
        "success": False,
        "raw": {"ok": False},
        "preview": None,
        "mkdir_without_write": False,
        "duplicate_write": False,
        "skipped_dup_write": False,
    }
    started = time.perf_counter()

    if state.wants_delete and tc.name in WRITE_TOOLS:
        content = (
            "ERROR: user asked to DELETE a file. "
            "Use delete_file instead of write_file/edit_file/apply_patch."
        )
        out.update(content=content, success=False, preview=content, raw={"ok": False})
    elif state.wants_write and tc.name in DELETE_TOOLS:
        content = "ERROR: user asked to CREATE/EDIT a file. Use write_file instead of delete_file."
        out.update(content=content, success=False, preview=content, raw={"ok": False})
    elif tc.name == "get_workspace" and state.get_workspace_seen:
        content = (
            f"Workspace is still `{state.workspace}`. Do NOT call get_workspace again. "
            + (
                "Next: call write_file for each source file with FULL code "
                "(write_file creates parent folders — no mkdir)."
                if state.wants_write or state.multi_file_project
                else "Continue with ls/read_file/edit_file as needed."
            )
        )
        out.update(
            content=content,
            success=True,
            preview=content[:800],
            raw={"ok": True, "output": content, "workspace": state.workspace},
        )
        log.info(
            "Coding agent: skipped duplicate get_workspace (already known) workspace=%s",
            state.workspace,
        )
    elif tc.name == "delegate_task":
        from backend.coding_agent.delegate import run_delegate_task

        args = tc.arguments if isinstance(tc.arguments, dict) else {}
        try:
            raw = await run_delegate_task(
                prompt=str(args.get("prompt") or ""),
                workspace=state.workspace,
                model_path=state.model_path,
                plan_mode=state.plan_mode,
                review_mode=state.review_mode,
                overlay=state.overlay if state.review_mode else None,
                chat_id=state.chat_id,
                require_bash_approval=state.require_bash_approval,
                temperature=state.temperature,
                max_tokens=state.max_tokens,
                request_extra=state.request_extra,
                event_callback=state.event_callback,
                delegate_depth=state.delegate_depth,
                cancel_event=state.cancel_event,
            )
            content = format_result(raw)
            success = bool(raw.get("ok"))
            out.update(
                content=content,
                success=success,
                preview=(content[:800] if content else None),
                raw=raw,
            )
        except Exception as exc:
            content = f"ERROR: {exc}"
            out.update(
                content=content,
                success=False,
                preview=content,
                raw={"ok": False, "error": content},
            )
    elif (
        tc.name == "write_file"
        and isinstance(tc.arguments, dict)
        and _norm_path(tc.arguments.get("path")) in state.written_paths
    ):
        dup_rel = _norm_path(tc.arguments.get("path"))
        content = (
            f"`{dup_rel}` was already written earlier in this run. "
            "Do NOT rewrite the same path. "
            "Call write_file for a NEW path with FULL code "
            "(names from the user request)."
        )
        out.update(
            content=content,
            success=True,
            preview=content[:800],
            raw={"ok": True, "output": content, "path": dup_rel, "changed": False},
            duplicate_write=True,
            skipped_dup_write=True,
        )
        log.info("Coding agent: skipped duplicate write_file path=%s", dup_rel)
    else:
        try:
            args = tc.arguments if isinstance(tc.arguments, dict) else {}
            if tc.name in state.mcp_names:
                from backend.coding_agent.mcp_bridge import execute_mcp_tool_for_coding

                raw = await execute_mcp_tool_for_coding(
                    platform=state.mcp_platform,
                    mcp_context=state.mcp_context,
                    name_map=state.mcp_name_map or {},
                    tool_name=tc.name,
                    arguments=args,
                )
            else:
                denied = await _await_bash_approval_if_needed(
                    tool_name=tc.name,
                    arguments=args,
                    workspace=state.workspace,
                    chat_id=state.chat_id,
                    broker=state.bash_broker,
                    event_callback=state.event_callback,
                )
                raw = denied or await dispatch_coding_tool(
                    tc.name,
                    args,
                    workspace=state.workspace,
                    plan_mode=state.plan_mode,
                    review_mode=state.review_mode,
                    overlay=state.overlay if state.review_mode else None,
                    cancel_event=state.cancel_event,
                )
            content = format_result(raw)
            success = bool(raw.get("ok"))
            preview = content[:800] if content else None
            if success and tc.name == "get_workspace":
                state.get_workspace_seen = True
                if state.wants_write or state.multi_file_project:
                    content = (
                        f"{content}\n"
                        "NOTE: workspace path is known. Skip further get_workspace. "
                        "Next for a project: write_file with FULL code for each source file "
                        "(parents are created automatically — do not mkdir via bash)."
                    )
                    preview = content[:800]
            if success and tc.name == "write_file":
                rel = _norm_path((raw or {}).get("path") or args.get("path"))
                if rel:
                    state.written_paths.add(rel)
                    if not bool((raw or {}).get("changed", True)):
                        out["duplicate_write"] = True
                        if (raw or {}).get("staged") is not True and (raw or {}).get("content") is None:
                            out["skipped_dup_write"] = True
                        content = (
                            f"{content}\n"
                            f"NOTE: `{rel}` content unchanged. "
                            "Do NOT rewrite it. Next: a DIFFERENT new file path."
                        )
                        preview = content[:800]
            if (
                success
                and tc.name == "bash"
                and isinstance(tc.arguments, dict)
                and MKDIR_BASH_RE.search(str(tc.arguments.get("command") or ""))
            ):
                out["mkdir_without_write"] = True
                content = (
                    f"{content}\n"
                    "NOTE: folder ready (or already existed). Do NOT mkdir again. "
                    "Next: write_file for each source file with FULL code "
                    "under that project folder."
                )
                preview = content[:800]
            out.update(content=content, success=success, preview=preview, raw=raw)
        except Exception as exc:
            content = f"ERROR: {exc}"
            out.update(
                content=content,
                success=False,
                preview=content,
                raw={"ok": False, "error": content},
            )

    duration_ms = int((time.perf_counter() - started) * 1000)
    raw = out["raw"]
    success = out["success"]
    content = out["content"]
    preview = out["preview"]
    note = mutation_note_from_raw(tc.name, raw if success else None)
    if note:
        state.mutation_notes.append(note)
    arg_path = (tc.arguments or {}).get("path") if isinstance(tc.arguments, dict) else None
    log.info(
        "Coding agent: tool done name=%s ok=%s duration_ms=%s path=%s created=%s changed=%s staged=%s +%s/-%s",
        tc.name,
        success,
        duration_ms,
        (note or {}).get("paths") or arg_path,
        (note or {}).get("created"),
        (note or {}).get("changed"),
        (note or {}).get("staged"),
        (note or {}).get("lines_added"),
        (note or {}).get("lines_removed"),
    )
    await _emit(
        state.event_callback,
        {
            "type": "mcp_tool_end",
            "server_id": "coding",
            "tool": tc.name,
            "qualified_name": f"coding:{tc.name}",
            "call_id": call_id,
            "success": success,
            "duration_ms": duration_ms,
            "timestamp": time.time(),
            "workspace": state.workspace,
            "error": None if success else content,
            "result_preview": preview if success else None,
            "result": content if success else None,
            "arguments": tc.arguments if isinstance(tc.arguments, dict) else {},
            "mutation": note,
        },
    )
    if success and raw.get("plan_update"):
        plan = str((raw.get("plan_update") or {}).get("plan") or "")
        if plan:
            state.active_plan = plan
            await _emit(
                state.event_callback,
                {"type": "plan_update", "plan": plan, "timestamp": time.time()},
            )
    if success:
        await _emit_pending_from_raw(state.event_callback, raw, workspace=state.workspace)
        if tc.name in WRITE_TOOLS or tc.name in DELETE_TOOLS:
            if (
                isinstance(raw, dict)
                and tc.name == "write_file"
                and raw.get("content") is None
                and isinstance(tc.arguments, dict)
                and tc.arguments.get("content") is not None
            ):
                raw = {
                    **raw,
                    "content": tc.arguments.get("content"),
                    "path": raw.get("path") or tc.arguments.get("path"),
                }
                out["raw"] = raw
            await _emit_file_change_from_raw(
                state.event_callback,
                raw,
                workspace=state.workspace,
                tool=tc.name,
            )
    out["note"] = note
    return out


async def execute_tool_round(
    tool_calls: List[Any],
    *,
    state: ToolRoundState,
    max_tool_calls: int,
) -> ToolRoundResult:
    """Один batch tool_calls: мутации строго по очереди, read-only можно параллельно."""
    if is_cancelled(state.cancel_event):
        return ToolRoundResult(tool_messages=[], cancelled=True)

    result = ToolRoundResult(tool_messages=[])
    base = state.tool_calls_executed

    # Сначала все start в UI (спиннеры).
    for idx, tc in enumerate(tool_calls):
        if state.tool_calls_executed + idx >= max_tool_calls:
            break
        await _emit(
            state.event_callback,
            {
                "type": "mcp_tool_start",
                "server_id": "coding",
                "tool": tc.name,
                "qualified_name": f"coding:{tc.name}",
                "call_id": _call_id(tc, base, idx),
                "timestamp": time.time(),
                "workspace": state.workspace,
                "arguments": tc.arguments if isinstance(tc.arguments, dict) else {},
            },
        )

    # Порядок сохраняем: подряд идущие read-only — параллельно, мутации — по одной.
    indexed = list(enumerate(tool_calls))
    i = 0
    while i < len(indexed):
        if is_cancelled(state.cancel_event):
            result.cancelled = True
            break
        if state.tool_calls_executed >= max_tool_calls:
            for j in range(i, len(indexed)):
                tc = indexed[j][1]
                result.tool_messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": tc.id,
                        "name": tc.name,
                        "content": "ERROR: max_tool_calls reached",
                    }
                )
            break

        idx, tc = indexed[i]
        if tc.name not in ORIENT_TOOLS:
            result.round_only_orient = False

        # Набираем подряд идущий read-only batch (с учётом лимита tool_calls).
        if tc.name in READONLY_TOOLS and tc.name not in MUTATING_TOOLS:
            batch: List[tuple[int, Any]] = []
            while i < len(indexed):
                jdx, jtc = indexed[i]
                if jtc.name not in READONLY_TOOLS or state.tool_calls_executed + len(batch) >= max_tool_calls:
                    break
                if jtc.name not in ORIENT_TOOLS:
                    result.round_only_orient = False
                batch.append((jdx, jtc))
                i += 1
            if len(batch) == 1:
                jdx, jtc = batch[0]
                one = await _execute_one_tool(jtc, state=state, call_id=_call_id(jtc, base, jdx))
                _apply_one_result(state, result, jtc, one)
            else:
                gathered = await asyncio.gather(
                    *[
                        _execute_one_tool(jtc, state=state, call_id=_call_id(jtc, base, jdx))
                        for jdx, jtc in batch
                    ]
                )
                for (jdx, jtc), one in zip(batch, gathered):
                    _apply_one_result(state, result, jtc, one)
                    if result.ask_user:
                        return result
            continue

        one = await _execute_one_tool(tc, state=state, call_id=_call_id(tc, base, idx))
        _apply_one_result(state, result, tc, one)
        i += 1
        if result.ask_user:
            return result

    return result


def _apply_one_result(
    state: ToolRoundState,
    result: ToolRoundResult,
    tc: Any,
    one: Dict[str, Any],
) -> None:
    if one.get("mkdir_without_write"):
        result.mkdir_without_write = True
    if one.get("duplicate_write"):
        result.round_duplicate_write = True
        state.duplicate_write_hits += 1
    state.tool_calls_executed += 1
    skipped = bool(one.get("skipped_dup_write"))
    if one.get("success") and tc.name in WRITE_TOOLS and not skipped:
        state.write_tools_executed += 1
    if one.get("success") and tc.name in DELETE_TOOLS:
        state.delete_tools_executed += 1
    result.tool_messages.append(
        {
            "role": "tool",
            "tool_call_id": tc.id,
            "name": tc.name,
            "content": one.get("content") or "",
        }
    )
    raw = one.get("raw") or {}
    if one.get("success") and raw.get("plan_update"):
        state.active_plan = str((raw.get("plan_update") or {}).get("plan") or "") or state.active_plan
    if one.get("success") and raw.get("await_user") and raw.get("ask_user"):
        result.ask_user = dict(raw["ask_user"])
