"""Многораундовый function-calling loop coding-агента."""

from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Dict, List, Optional

from backend.coding_agent.loop_guard import LoopGuardState
from backend.coding_agent.plan_flow import PLAN_MODE_DIRECTIVE, build_active_plan_note
from backend.coding_agent.tool_parsing import extract_tool_calls_from_content
from backend.coding_agent.bash_approval import get_bash_approval_broker
from backend.coding_agent.context_compact import compact_tool_history
from backend.coding_agent.run_cancel import begin_run, end_run, is_cancelled
from backend.coding_agent.tool_executor import ToolRoundState, execute_tool_round
from backend.coding_agent.tool_registry import coding_tool_schemas
from backend.coding_agent.turn_policy import (
    FILE_MUTATION_CLAIM_RE as _FILE_MUTATION_CLAIM_RE,
    append_nudge,
    duplicate_write_nudge,
    last_user_message as _last_user_message,
    message_wants_coding_agent,
    mkdir_nudge,
    multi_file_continue_nudge,
    mutation_note_from_raw as _mutation_note_from_raw,
    orient_nudge,
    user_corpus as _user_corpus,
    wants_delete as _wants_delete,
    wants_edit as _wants_edit,
    wants_multi_file_project as _wants_multi_file_project,
    wants_write as _wants_write,
)
from backend.coding_agent.tools import (
    CODING_SYSTEM_HINT,
    FileOverlay,
    execute_coding_tool,
    format_tool_result_for_llm,
)
from backend.llm_providers import get_registry
from backend.mcp.resolvers import build_chat_messages
from backend.settings.config import get_settings
from backend.settings.logging import get_logger

log = get_logger(__name__)

CodingEventCallback = Callable[[Dict[str, Any]], Awaitable[None]]


@dataclass
class CodingLoopResult:
    content: str
    tool_calls_executed: int = 0
    iterations: int = 0
    mode: str = "coding_native_tools"
    workspace: str = ""
    plan_mode: bool = False
    review_mode: bool = False
    pending_ask_user: Optional[Dict[str, Any]] = None
    active_plan: Optional[str] = None


async def _emit(
    callback: Optional[CodingEventCallback],
    payload: Dict[str, Any],
) -> None:
    if not callback:
        return
    import asyncio

    from backend.mcp.tool_labels import attach_display_labels

    event = dict(payload or {})
    et = str(event.get("type") or "")
    if et in ("mcp_tool_start", "mcp_tool_end"):
        attach_display_labels(
            event,
            success=event.get("success") if et == "mcp_tool_end" else None,
        )
    await callback(event)
    # Дать сокету отправить start до долгого bash/MCP.
    if et == "mcp_tool_start":
        await asyncio.sleep(0)


_FILE_CHANGE_CONTENT_LIMIT = 200_000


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
    """UI live-update: дерево + превью кода по ходу write/edit (как в Cursor)."""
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


async def _ensure_model_loaded(model_path: str) -> bool:
    registry = await get_registry()
    provider, model_id = registry.resolve(model_path)
    if not model_id:
        models = await provider.list_models()
        model_id = models[0].model_id if models else ""
    if not model_id:
        return False
    return await provider.ensure_model_loaded(model_id)


def _coding_limits() -> tuple[int, int]:
    cfg = get_settings()
    coding = getattr(cfg, "coding_agent", None)
    max_rounds = int(getattr(coding, "max_rounds", 20) or 20)
    max_tools = int(getattr(coding, "max_tool_calls", 40) or 40)
    return max(1, max_rounds), max(1, max_tools)


_DELETE_INTENT_RE = re.compile(
    r"(удали|удалить|delete|remove|unlink|стер|убери)\s+(?:файл\s+)?",
    re.IGNORECASE,
)

_EDIT_INTENT_RE = re.compile(
    r"(измени|изменить|поменяй|поменять|замени|заменить|replace|update|edit|перепиши|переписать)",
    re.IGNORECASE,
)

_JSON_FILES_RE = re.compile(
    r"\{[\s\S]*?\"files\"\s*:\s*\[[\s\S]*?\][\s\S]*?\}",
    re.IGNORECASE,
)

_TRANSIENT_CONNECT_RE = re.compile(
    r"(disconnected without sending a response|connection (?:reset|refused|aborted)|"
    r"all connection attempts failed|connect(?:ion)? ?error|"
    r"server disconnected|temporarily unavailable|service unavailable|503|502)",
    re.IGNORECASE,
)
_READ_TIMEOUT_RE = re.compile(r"read.?timed? ?out|ReadTimeout", re.IGNORECASE)


def _is_read_timeout_error(exc: BaseException) -> bool:
    name = type(exc).__name__.lower()
    if "readtimeout" in name or name == "timeout":
        return True
    return bool(_READ_TIMEOUT_RE.search(str(exc or "")) or _READ_TIMEOUT_RE.search(name))


def _is_retryable_llm_connect_error(exc: BaseException) -> bool:
    """Retry только на обрыв/коннект. ReadTimeout НЕ ретраим — LLM ещё может генерировать ответ."""
    if _is_read_timeout_error(exc):
        return False
    msg = str(exc or "")
    if _TRANSIENT_CONNECT_RE.search(msg):
        return True
    name = type(exc).__name__.lower()
    return any(tok in name for tok in ("connect", "remoteprotocol", "remote"))


def _is_transient_llm_error(exc: BaseException) -> bool:
    return _is_read_timeout_error(exc) or _is_retryable_llm_connect_error(exc)


def _llm_wait_status_message(
    *,
    iteration: int,
    wants_write: bool,
    wants_delete: bool,
    write_tools_executed: int,
    delete_tools_executed: int,
    multi_file_project: bool,
) -> str:
    """Человекочитаемый статус ожидания LLM (для UI heartbeat)."""
    round_n = iteration + 1
    if wants_delete and delete_tools_executed == 0:
        return f"Ждём ответ модели… раунд {round_n} (удаление файла)"
    if wants_write and write_tools_executed == 0:
        if multi_file_project:
            return (
                f"Ждём ответ модели… раунд {round_n} "
                "(после обзора — ожидаем write_file с кодом)"
            )
        return f"Ждём ответ модели… раунд {round_n} (ожидаем write_file / edit_file)"
    if wants_write and write_tools_executed > 0:
        return (
            f"Ждём ответ модели… раунд {round_n} "
            f"(уже записано файлов: {write_tools_executed}, продолжаем)"
        )
    return f"Ждём ответ модели… раунд {round_n}"


async def _await_chat_completion_with_heartbeat(
    *,
    chat_task: "asyncio.Task[Any]",
    cancel_event: asyncio.Event,
    event_callback: Optional[CodingEventCallback],
    status_message: str,
    round_num: int,
    heartbeat_sec: float = 8.0,
) -> Any:
    """Ждать LLM; периодически слать llm_wait, чтобы UI не выглядел «зависшим»."""
    cancel_waiter = asyncio.create_task(cancel_event.wait())
    started = time.time()
    beat = 0
    try:
        while True:
            done, _pending = await asyncio.wait(
                {chat_task, cancel_waiter},
                timeout=max(2.0, float(heartbeat_sec)),
                return_when=asyncio.FIRST_COMPLETED,
            )
            if not done:
                beat += 1
                elapsed = int(time.time() - started)
                await _emit(
                    event_callback,
                    {
                        "type": "llm_wait",
                        "round": round_num,
                        "elapsed_sec": elapsed,
                        "heartbeat": beat,
                        "message": status_message,
                        "timestamp": time.time(),
                    },
                )
                continue
            for task in _pending:
                task.cancel()
                try:
                    await task
                except (asyncio.CancelledError, Exception):
                    pass
            if cancel_waiter in done and is_cancelled(cancel_event):
                if not chat_task.done():
                    chat_task.cancel()
                    try:
                        await chat_task
                    except (asyncio.CancelledError, Exception):
                        pass
                return None
            return chat_task.result()
    finally:
        if not cancel_waiter.done():
            cancel_waiter.cancel()
            try:
                await cancel_waiter
            except (asyncio.CancelledError, Exception):
                pass


def _friendly_fc_error(exc: BaseException) -> str:
    if _is_read_timeout_error(exc):
        return (
            "Coding agent: LLM не успел ответить вовремя (длинная генерация write_file). "
            "Повторите запрос — timeout для coding увеличен; не перезапускайте llm-service во время ответа."
        )
    if _is_retryable_llm_connect_error(exc):
        return (
            "Coding agent: LLM временно недоступен (обрыв соединения или рестарт сервиса). "
            "Дождитесь загрузки модели и повторите запрос."
        )
    return f"Coding agent error: {exc}"


def _log_coding_run_summary(
    *,
    workspace: str,
    mode: str,
    iterations: int,
    tool_calls_executed: int,
    write_tools_executed: int,
    delete_tools_executed: int,
    mutation_notes: List[Dict[str, Any]],
    review_mode: bool = False,
) -> None:
    created_paths: List[str] = []
    changed_paths: List[str] = []
    staged_paths: List[str] = []
    for note in mutation_notes:
        for path in note.get("paths") or []:
            if note.get("created"):
                created_paths.append(path)
            if note.get("changed"):
                changed_paths.append(path)
            if note.get("staged"):
                staged_paths.append(path)
    # unique preserve order
    def _uniq(items: List[str]) -> List[str]:
        seen = set()
        out: List[str] = []
        for item in items:
            if item in seen:
                continue
            seen.add(item)
            out.append(item)
        return out

    created_paths = _uniq(created_paths)
    changed_paths = _uniq(changed_paths)
    staged_paths = _uniq(staged_paths)
    log.info(
        "Coding agent: run summary mode=%s iterations=%s tools=%s writes=%s deletes=%s "
        "created=%s changed=%s staged=%s review=%s workspace=%s created_paths=%s changed_paths=%s",
        mode,
        iterations,
        tool_calls_executed,
        write_tools_executed,
        delete_tools_executed,
        len(created_paths),
        len(changed_paths),
        len(staged_paths),
        review_mode,
        workspace,
        created_paths[:20],
        changed_paths[:20],
    )

_TOOL_CALL_BLOCK_RE = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.DOTALL | re.IGNORECASE)


def _extract_tool_calls_from_content(content: str) -> List[Any]:
    """Парсит <tool_call>{json}</tool_call> из текста (Qwen/llama.cpp без native FC)."""
    from backend.llm_providers.base import ToolCall

    out: List[ToolCall] = []
    if not content:
        return out
    for idx, match in enumerate(_TOOL_CALL_BLOCK_RE.findall(content)):
        try:
            data = json.loads(match)
            name = str(data.get("name") or "").strip()
            if not name:
                continue
            args = data.get("arguments") or {}
            if not isinstance(args, dict):
                args = {"raw": args}
            out.append(
                ToolCall(
                    id=f"parsed_{idx}_{int(time.time())}",
                    name=name,
                    arguments=args,
                )
            )
        except (json.JSONDecodeError, TypeError, ValueError):
            continue
    return out


def _parse_simple_delete_request(user_text: str) -> Optional[str]:
    text = (user_text or "").strip()
    if not text:
        return None
    match = re.search(
        r"(?:удали|удалить|delete|remove|убери)\s+(?:файл\s+)?[`\"']?([\w./\\-]+\.\w+)[`\"']?",
        text,
        re.I,
    )
    if match:
        return match.group(1).replace("\\", "/").lstrip("/")
    return None


def _parse_simple_write_request(user_text: str) -> Optional[tuple[str, str]]:
    """Детерминированный разбор простых запросов «создай файл X» без LLM tools."""
    text = (user_text or "").strip()
    if not text or _DELETE_INTENT_RE.search(text):
        return None

    if re.search(r"hello\.py", text, re.I):
        if re.search(r"hello\.world|hello world", text, re.I):
            return ("hello.py", "print('hello.world')\n")
        print_match = re.search(r"print\s*\(\s*['\"]([^'\"]+)['\"]", text)
        if print_match:
            return ("hello.py", f"print('{print_match.group(1)}')\n")
        return ("hello.py", "print('hello.world')\n")

    if re.search(r"index\.html", text, re.I) and re.search(
        r"лендинг|landing|сайт|html|страниц", text, re.I
    ):
        return (
            "index.html",
            "<!DOCTYPE html>\n<html lang=\"ru\">\n<head><meta charset=\"utf-8\">"
            "<title>Landing</title></head>\n<body><h1>Hello</h1></body>\n</html>\n",
        )

    file_match = re.search(
        r"(?:создай|create|write|запиши|сохрани|напиши|написать)\s+(?:файл\s+)?[`\"']?([\w./\\-]+\.\w+)[`\"']?",
        text,
        re.I,
    )
    if not file_match:
        file_match = re.search(
            r"(?:напиши|написать)\s+[`\"']?([\w./\\-]+\.\w+)[`\"']?",
            text,
            re.I,
        )
    if not file_match:
        file_match = re.search(
            r"\b([\w.-]+\.(?:py|html|js|ts|tsx|jsx|txt|md|json|css|yaml|yml))\b",
            text,
            re.I,
        )
    if not file_match:
        return None

    path = file_match.group(1).replace("\\", "/").lstrip("/")
    content_match = re.search(
        r"(?:содержим(?:ым|ие)|content|код|code)\s*[:=]?\s*[`\"']?(.+?)[`\"']?\s*$",
        text,
        re.I | re.S,
    )
    if content_match:
        return (path, content_match.group(1).strip() + "\n")

    output_match = re.search(
        r"(?:с\s+выводом|выводом|вывод)\s+(['\"])(.+?)\1",
        text,
        re.I,
    )
    if output_match and path.endswith(".py"):
        msg = output_match.group(2).strip().replace("'", "\\'")
        return (path, f"print('{msg}')\n")

    print_match = re.search(r"print\s*\(\s*['\"]([^'\"]+)['\"]", text)
    if print_match and path.endswith(".py"):
        return (path, f"print('{print_match.group(1)}')\n")

    return None


def _extract_edit_target_text(text: str) -> Optional[str]:
    patterns = [
        r"(?:код\s+вывода|вывод|текст)\s+(?:в\s+файле\s+)?на\s+(['\"])(.+?)\1",
        r"на\s+(['\"])(.+?)\1",
        r"текст\s+на\s+(.+?)\s+в\s+(?:этом\s+)?файл",
        r"на\s+(.+?)\s+в\s+(?:этом\s+)?файл",
    ]
    for pat in patterns:
        m = re.search(pat, text, re.I | re.S)
        if m:
            val = (m.group(2) if m.lastindex and m.lastindex >= 2 else m.group(1)).strip()
            return val.rstrip("!. ")
    return None


def _infer_edit_path(text: str, workspace: str, messages: List[Dict[str, Any]]) -> Optional[str]:
    m = re.search(r"\b([\w./\\-]+\.\w+)\b", text)
    if m:
        return m.group(1).replace("\\", "/").lstrip("/")
    if re.search(r"этом файле|в файле|this file|the file", text, re.I):
        for msg in reversed(messages):
            c = str(msg.get("content") or "")
            fm = re.search(r"\b([\w.-]+\.(?:py|html|js|ts|tsx|jsx|txt|md|json|css|yaml|yml))\b", c, re.I)
            if fm:
                return fm.group(1).replace("\\", "/")
        from pathlib import Path

        ws = Path(workspace)
        if (ws / "test.py").is_file():
            return "test.py"
        py_files = sorted(ws.glob("*.py"))
        if len(py_files) == 1:
            return py_files[0].name
    return None


def _replace_print_in_content(content: str, new_text: str) -> Optional[str]:
    m = re.search(r"print\s*\(\s*(['\"])(.*?)\1\s*\)", content, re.S)
    if not m:
        return None
    q = m.group(1)
    escaped = new_text.replace("\\", "\\\\").replace(q, f"\\{q}")
    return content[: m.start()] + f"print({q}{escaped}{q})" + content[m.end() :]


def _parse_simple_edit_request(
    user_text: str,
    *,
    workspace: str,
    messages: List[Dict[str, Any]],
) -> Optional[tuple[str, str]]:
    text = (user_text or "").strip()
    if not text or not _EDIT_INTENT_RE.search(text):
        return None
    new_text = _extract_edit_target_text(text)
    if not new_text:
        return None
    path = _infer_edit_path(text, workspace, messages)
    if not path:
        return None
    return (path, new_text)


def _read_workspace_file_text(workspace: str, path: str) -> Optional[str]:
    from backend.coding_agent.workspace import resolve_under_workspace

    try:
        p = resolve_under_workspace(workspace, path, must_exist=True)
        return p.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return None


async def _execute_direct_edit_fallback(
    user_text: str,
    *,
    workspace: str,
    plan_mode: bool,
    event_callback: Optional[CodingEventCallback],
    messages: List[Dict[str, Any]],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
) -> Optional[CodingLoopResult]:
    """Если модель не вызвала edit_file — пробуем изменить файл сами."""
    if plan_mode:
        return None
    spec = _parse_simple_edit_request(user_text, workspace=workspace, messages=messages)
    if not spec:
        return None

    path, new_text = spec
    original = _read_workspace_file_text(workspace, path)
    if original is None:
        return None

    updated = _replace_print_in_content(original, new_text)
    if updated is None and path.endswith(".py"):
        q = '"' if "'" in new_text and '"' not in new_text else "'"
        escaped = new_text.replace("\\", "\\\\").replace(q, f"\\{q}")
        updated = f"print({q}{escaped}{q})\n"
    if updated is None or updated == original:
        return None

    log.info("Coding agent: direct edit fallback path=%s workspace=%s", path, workspace)
    ok = await _write_one_file(
        path,
        updated,
        workspace=workspace,
        plan_mode=plan_mode,
        event_callback=event_callback,
        review_mode=review_mode,
        overlay=overlay,
    )
    if not ok:
        return None

    return CodingLoopResult(
        content=f"Файл изменён: `{path}` → `{new_text}` (workspace: {workspace}).",
        tool_calls_executed=1,
        iterations=0,
        mode="coding_direct_edit_fallback",
        workspace=workspace,
        plan_mode=plan_mode,
    )


async def _write_one_file(
    path: str,
    content: str,
    *,
    workspace: str,
    plan_mode: bool,
    event_callback: Optional[CodingEventCallback],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
) -> bool:
    started = time.perf_counter()
    args = {"path": path, "content": content}
    await _emit(
        event_callback,
        {
            "type": "mcp_tool_start",
            "server_id": "coding",
            "tool": "write_file",
            "qualified_name": "coding:write_file",
            "timestamp": time.time(),
            "workspace": workspace,
            "arguments": {"path": path},
        },
    )
    try:
        raw = await execute_coding_tool(
            "write_file",
            args,
            workspace=workspace,
            plan_mode=plan_mode,
            review_mode=review_mode,
            overlay=overlay if review_mode else None,
        )
        success = bool(raw.get("ok"))
        preview = format_tool_result_for_llm(raw)[:800] if success else None
        err = None if success else format_tool_result_for_llm(raw)
    except Exception as exc:
        success = False
        preview = None
        err = str(exc)
        raw = {"ok": False, "error": err}

    duration_ms = int((time.perf_counter() - started) * 1000)
    note = _mutation_note_from_raw("write_file", raw if success else None)
    await _emit(
        event_callback,
        {
            "type": "mcp_tool_end",
            "server_id": "coding",
            "tool": "write_file",
            "qualified_name": "coding:write_file",
            "success": success,
            "duration_ms": duration_ms,
            "timestamp": time.time(),
            "workspace": workspace,
            "arguments": {"path": path},
            "error": err,
            "result_preview": preview,
            "mutation": note,
        },
    )
    if success:
        # content для live-preview в UI (даже если write на диск уже прошёл)
        if isinstance(raw, dict) and raw.get("content") is None:
            raw = {**raw, "content": content, "path": raw.get("path") or path}
        await _emit_pending_from_raw(event_callback, raw, workspace=workspace)
        await _emit_file_change_from_raw(
            event_callback, raw, workspace=workspace, tool="write_file"
        )
    return success


def _parse_files_json_payload(text: str) -> List[tuple[str, str]]:
    raw = (text or "").strip()
    if not raw:
        return []
    candidates: List[str] = [raw]
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw, re.I)
    if fence:
        candidates.insert(0, fence.group(1).strip())
    m = _JSON_FILES_RE.search(raw)
    if m:
        candidates.insert(0, m.group(0))
    for cand in candidates:
        try:
            data = json.loads(cand)
        except (json.JSONDecodeError, TypeError):
            continue
        files = data.get("files") if isinstance(data, dict) else None
        if not isinstance(files, list):
            continue
        out: List[tuple[str, str]] = []
        for item in files:
            if not isinstance(item, dict):
                continue
            path = str(item.get("path") or "").strip().replace("\\", "/").lstrip("/")
            if not path or ".." in path.split("/"):
                continue
            content = item.get("content")
            if content is None:
                continue
            out.append((path, str(content)))
        if out:
            return out
    return []


async def _execute_direct_write_fallback(
    user_text: str,
    *,
    workspace: str,
    plan_mode: bool,
    event_callback: Optional[CodingEventCallback],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
) -> Optional[CodingLoopResult]:
    """Если модель не вызвала write_file — пробуем записать файл сами."""
    if plan_mode:
        return None
    spec = _parse_simple_write_request(user_text)
    if not spec:
        return None

    path, content = spec
    log.info("Coding agent: direct write fallback path=%s workspace=%s", path, workspace)
    success = await _write_one_file(
        path,
        content,
        workspace=workspace,
        plan_mode=plan_mode,
        event_callback=event_callback,
        review_mode=review_mode,
        overlay=overlay,
    )
    if not success:
        return None

    return CodingLoopResult(
        content=f"Файл записан: `{path}` (workspace: {workspace}).",
        tool_calls_executed=1,
        iterations=0,
        mode="coding_direct_write_fallback",
        workspace=workspace,
        plan_mode=plan_mode,
    )


async def _execute_json_files_scaffold(
    user_text: str,
    *,
    provider: Any,
    model_id: str,
    workspace: str,
    plan_mode: bool,
    event_callback: Optional[CodingEventCallback],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
    temperature: float = 0.2,
    max_tokens: int = 8192,
    request_extra: Optional[Dict[str, Any]] = None,
) -> Optional[CodingLoopResult]:
    """Fallback для multi-file: отдельный completion без tools → JSON files → write_file."""
    if plan_mode:
        return None
    prompt_messages = [
        {
            "role": "system",
            "content": (
                "You are a coding scaffold generator. Return ONLY valid JSON, no markdown, no prose.\n"
                'Schema: {"files":[{"path":"relative/path.ext","content":"full file contents"},...]}\n'
                "Create a complete minimal working project for the user request. "
                "Include every source file with real code (not placeholders)."
            ),
        },
        {"role": "user", "content": user_text},
    ]
    try:
        result = await provider.chat_completion(
            prompt_messages,
            model_id,
            temperature=temperature,
            max_tokens=max_tokens,
            tools=None,
            tool_choice=None,
            request_extra=request_extra,
        )
        content = getattr(result, "content", None) or ""
    except Exception as exc:
        log.warning("Coding agent: json files scaffold LLM failed: %s", exc)
        return None

    files = _parse_files_json_payload(content)
    if not files:
        log.warning(
            "Coding agent: json files scaffold empty/unparsed (content_len=%s)",
            len(content or ""),
        )
        return None

    written = 0
    paths: List[str] = []
    for path, file_content in files[:40]:
        ok = await _write_one_file(
            path,
            file_content,
            workspace=workspace,
            plan_mode=plan_mode,
            event_callback=event_callback,
            review_mode=review_mode,
            overlay=overlay,
        )
        if ok:
            written += 1
            paths.append(path)

    if written == 0:
        return None

    listed = ", ".join(f"`{p}`" for p in paths[:12])
    more = f" (+{written - 12})" if written > 12 else ""
    return CodingLoopResult(
        content=f"Создано файлов: {written} — {listed}{more} (workspace: {workspace}).",
        tool_calls_executed=written,
        iterations=0,
        mode="coding_json_files_scaffold",
        workspace=workspace,
        plan_mode=plan_mode,
        review_mode=review_mode,
    )


async def _execute_direct_delete_fallback(
    user_text: str,
    *,
    workspace: str,
    plan_mode: bool,
    event_callback: Optional[CodingEventCallback],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
) -> Optional[CodingLoopResult]:
    """Если модель не вызвала delete_file — пробуем удалить файл сами."""
    if plan_mode:
        return None
    path = _parse_simple_delete_request(user_text)
    if not path:
        return None

    log.info("Coding agent: direct delete fallback path=%s workspace=%s", path, workspace)

    started = time.perf_counter()
    await _emit(
        event_callback,
        {
            "type": "mcp_tool_start",
            "server_id": "coding",
            "tool": "delete_file",
            "qualified_name": "coding:delete_file",
            "timestamp": time.time(),
        },
    )
    try:
        raw = await execute_coding_tool(
            "delete_file",
            {"path": path},
            workspace=workspace,
            plan_mode=plan_mode,
            review_mode=review_mode,
            overlay=overlay if review_mode else None,
        )
        success = bool(raw.get("ok"))
        preview = format_tool_result_for_llm(raw)[:800] if success else None
        err = None if success else format_tool_result_for_llm(raw)
    except Exception as exc:
        success = False
        preview = None
        err = str(exc)
        raw = {"ok": False, "error": err}

    duration_ms = int((time.perf_counter() - started) * 1000)
    await _emit(
        event_callback,
        {
            "type": "mcp_tool_end",
            "server_id": "coding",
            "tool": "delete_file",
            "qualified_name": "coding:delete_file",
            "success": success,
            "duration_ms": duration_ms,
            "timestamp": time.time(),
            "error": err,
            "result_preview": preview,
        },
    )
    await _emit_pending_from_raw(event_callback, raw if success else None, workspace=workspace)

    if not success:
        return None

    return CodingLoopResult(
        content=f"Файл удалён: `{path}` (workspace: {workspace}).",
        tool_calls_executed=1,
        iterations=0,
        mode="coding_direct_delete_fallback",
        workspace=workspace,
        plan_mode=plan_mode,
    )


class CodingAgentLoop:
    async def run(
        self,
        *,
        messages: List[Dict[str, Any]],
        model_path: str,
        workspace: str,
        plan_mode: bool = False,
        review_mode: bool = False,
        approved_plan: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 4096,
        request_extra: Optional[Dict[str, Any]] = None,
        event_callback: Optional[CodingEventCallback] = None,
        max_rounds: Optional[int] = None,
        chat_id: Optional[str] = None,
        require_bash_approval: Optional[bool] = None,
        extra_tools: Optional[List[Dict[str, Any]]] = None,
        mcp_platform: Any = None,
        mcp_context: Any = None,
        mcp_name_map: Optional[Dict[str, Any]] = None,
        overlay: Optional[FileOverlay] = None,
        cancel_event: Optional[asyncio.Event] = None,
        delegate_depth: int = 0,
    ) -> CodingLoopResult:
        cfg_rounds, max_tool_calls = _coding_limits()
        if max_rounds is not None:
            try:
                cfg_rounds = max(1, int(max_rounds))
            except (TypeError, ValueError):
                pass
        max_rounds = cfg_rounds
        registry = await get_registry()
        provider, model_id = registry.resolve(model_path)
        provider_id = getattr(provider, "id", provider.__class__.__name__)
        if not model_id:
            models = await provider.list_models()
            model_id = models[0].model_id if models else ""
        if not model_id:
            return CodingLoopResult(
                content="Coding agent: модель недоступна",
                workspace=workspace,
                plan_mode=plan_mode,
            )

        tools = coding_tool_schemas(extra_tools=extra_tools)
        mcp_names = set((mcp_name_map or {}).keys())
        working = list(messages)
        multi_write_nudges = 0
        orient_rounds_without_write = 0
        active_plan = (approved_plan or "").strip() or None
        owned_overlay = overlay is None
        if overlay is None:
            overlay = {}
        # Cursor-like: в BUILD любые write/edit/delete всегда staging → Accept/Reject.
        # Plan mode остаётся read-only (без staging/мутаций).
        # review_mode из UI больше не отключает staging (флаг оставлен для логов/совместимости).
        effective_review = not plan_mode
        # Bash HITL: явный флаг из UI; иначе безопасный default ON.
        bash_hitl = (
            bool(require_bash_approval)
            if require_bash_approval is not None
            else True
        )
        bash_broker = get_bash_approval_broker() if bash_hitl else None
        guard = LoopGuardState()
        req_extra = dict(request_extra or {})
        wants_write = _wants_write(working, plan_mode=plan_mode)
        wants_delete = _wants_delete(working, plan_mode=plan_mode)
        wants_edit = _wants_edit(working, plan_mode=plan_mode)
        wants_mutate = wants_write or wants_edit
        user_text = _last_user_message(working)
        multi_file_project = _wants_multi_file_project(
            _user_corpus(working) or user_text
        )
        simple_single_write = (
            _parse_simple_write_request(user_text) is not None and not multi_file_project
        )
        owned_cancel = cancel_event is None
        if cancel_event is None:
            cancel_event = await begin_run(chat_id)
        round_state = ToolRoundState(
            workspace=workspace,
            plan_mode=plan_mode,
            review_mode=effective_review,
            wants_write=wants_write or wants_edit,
            wants_delete=wants_delete,
            multi_file_project=multi_file_project,
            chat_id=chat_id,
            bash_broker=bash_broker,
            mcp_names=mcp_names,
            mcp_platform=mcp_platform,
            mcp_context=mcp_context,
            mcp_name_map=mcp_name_map,
            overlay=overlay,
            event_callback=event_callback,
            cancel_event=cancel_event,
            active_plan=active_plan,
            model_path=model_path,
            temperature=temperature,
            max_tokens=max_tokens,
            request_extra=req_extra,
            require_bash_approval=require_bash_approval,
            delegate_depth=int(delegate_depth or 0),
        )
        log.info(
            "Coding agent: start fc provider=%s model_path=%s model_id=%s workspace=%s plan_mode=%s review_mode=%s wants_write=%s wants_edit=%s wants_delete=%s multi_file=%s max_rounds=%s max_tool_calls=%s",
            provider_id,
            model_path,
            model_id,
            workspace,
            plan_mode,
            effective_review,
            wants_write,
            wants_edit,
            wants_delete,
            multi_file_project,
            max_rounds,
            max_tool_calls,
        )

        try:
            return await self._run_fc_loop(
                working=working,
                provider=provider,
                provider_id=provider_id,
                model_id=model_id,
                tools=tools,
                workspace=workspace,
                plan_mode=plan_mode,
                temperature=temperature,
                max_tokens=max_tokens,
                req_extra=req_extra,
                event_callback=event_callback,
                max_rounds=max_rounds,
                max_tool_calls=max_tool_calls,
                wants_write=wants_write,
                wants_delete=wants_delete,
                wants_edit=wants_edit,
                wants_mutate=wants_mutate,
                multi_file_project=multi_file_project,
                simple_single_write=simple_single_write,
                effective_review=effective_review,
                guard=guard,
                round_state=round_state,
                multi_write_nudges=multi_write_nudges,
                orient_rounds_without_write=orient_rounds_without_write,
                cancel_event=cancel_event,
            )
        finally:
            if owned_cancel:
                await end_run(chat_id, cancel_event)
            _ = owned_overlay  # overlay shared with parent when provided

    async def _run_fc_loop(
        self,
        *,
        working: List[Dict[str, Any]],
        provider: Any,
        provider_id: str,
        model_id: str,
        tools: List[Dict[str, Any]],
        workspace: str,
        plan_mode: bool,
        temperature: float,
        max_tokens: int,
        req_extra: Dict[str, Any],
        event_callback: Optional[CodingEventCallback],
        max_rounds: int,
        max_tool_calls: int,
        wants_write: bool,
        wants_delete: bool,
        wants_edit: bool,
        wants_mutate: bool,
        multi_file_project: bool,
        simple_single_write: bool,
        effective_review: bool,
        guard: LoopGuardState,
        round_state: ToolRoundState,
        multi_write_nudges: int,
        orient_rounds_without_write: int,
        cancel_event: asyncio.Event,
    ) -> CodingLoopResult:
        overlay = round_state.overlay
        active_plan = round_state.active_plan
        tool_calls_executed = round_state.tool_calls_executed
        write_tools_executed = round_state.write_tools_executed
        delete_tools_executed = round_state.delete_tools_executed
        mutation_notes = round_state.mutation_notes
        written_paths = round_state.written_paths
        duplicate_write_hits = round_state.duplicate_write_hits

        if wants_edit and not plan_mode:
            direct = await _execute_direct_edit_fallback(
                _last_user_message(working),
                workspace=workspace,
                plan_mode=plan_mode,
                event_callback=event_callback,
                messages=working,
                review_mode=effective_review,
                overlay=overlay if effective_review else None,
            )
            if direct:
                log.info("Coding agent: fast-path direct edit for simple request")
                return direct

        if wants_write and not plan_mode and simple_single_write:
            direct = await _execute_direct_write_fallback(
                _last_user_message(working),
                workspace=workspace,
                plan_mode=plan_mode,
                event_callback=event_callback,
                review_mode=effective_review,
                overlay=overlay if effective_review else None,
            )
            if direct:
                log.info("Coding agent: fast-path direct write for simple request")
                return direct

        # Local/llama.cpp часто игнорирует native tools — явно просим <tool_call> в system.
        pid = str(provider_id or "").lower()
        if tools and (
            "local" in pid
            or "llm" in pid
            or "llama" in pid
            or pid in ("llmsvc", "llm_svc", "llm-svc")
        ):
            tool_names = []
            for t in tools:
                try:
                    tool_names.append(t["function"]["name"])
                except (KeyError, TypeError):
                    continue
            fc_hint = (
                "Function calling: emit one or more blocks and nothing else when tools are needed:\n"
                '<tool_call>\n{"name": "write_file", "arguments": {"path": "file.ext", "content": "..."}}\n</tool_call>\n'
                f"Coding tools: {', '.join(tool_names) or 'write_file, edit_file, read_file, ls'}."
            )
            if working and working[0].get("role") == "system":
                working[0] = {
                    **working[0],
                    "content": f"{working[0].get('content') or ''}\n\n{fc_hint}",
                }
            else:
                working.insert(0, {"role": "system", "content": fc_hint})

        for iteration in range(max_rounds):
            if is_cancelled(cancel_event):
                return CodingLoopResult(
                    content="Coding agent: остановлено пользователем.",
                    tool_calls_executed=tool_calls_executed,
                    iterations=iteration,
                    mode="coding_cancelled",
                    workspace=workspace,
                    plan_mode=plan_mode,
                    active_plan=active_plan,
                )
            wait_msg = _llm_wait_status_message(
                iteration=iteration,
                wants_write=wants_write or wants_edit,
                wants_delete=wants_delete,
                write_tools_executed=write_tools_executed,
                delete_tools_executed=delete_tools_executed,
                multi_file_project=multi_file_project,
            )
            await _emit(
                event_callback,
                {
                    "type": "agent_step",
                    "round": iteration + 1,
                    "message": wait_msg,
                    "timestamp": time.time(),
                },
            )
            await _emit(
                event_callback,
                {
                    "type": "llm_wait",
                    "round": iteration + 1,
                    "elapsed_sec": 0,
                    "heartbeat": 0,
                    "message": wait_msg,
                    "timestamp": time.time(),
                },
            )
            try:
                log.info(
                    "Coding agent: iteration %s calling chat_completion (provider=%s model_id=%s)",
                    iteration + 1,
                    provider_id,
                    model_id,
                )
                force_tools = (
                    guard.force_answer is False
                    and (
                        (wants_mutate and write_tools_executed == 0)
                        or (wants_delete and delete_tools_executed == 0)
                    )
                )
                tools_payload = None if guard.force_answer else tools
                result = None
                last_fc_exc: Optional[BaseException] = None
                for fc_attempt in range(3):
                    if is_cancelled(cancel_event):
                        return CodingLoopResult(
                            content="Coding agent: остановлено пользователем.",
                            tool_calls_executed=tool_calls_executed,
                            iterations=iteration + 1,
                            mode="coding_cancelled",
                            workspace=workspace,
                            plan_mode=plan_mode,
                            active_plan=active_plan,
                        )
                    try:
                        chat_task = asyncio.create_task(
                            provider.chat_completion(
                                working,
                                model_id,
                                temperature=temperature,
                                max_tokens=max_tokens,
                                tools=tools_payload,
                                tool_choice="required" if force_tools and tools_payload else None,
                                request_extra=req_extra,
                            )
                        )
                        result = await _await_chat_completion_with_heartbeat(
                            chat_task=chat_task,
                            cancel_event=cancel_event,
                            event_callback=event_callback,
                            status_message=wait_msg,
                            round_num=iteration + 1,
                        )
                        if result is None and is_cancelled(cancel_event):
                            return CodingLoopResult(
                                content="Coding agent: остановлено пользователем.",
                                tool_calls_executed=tool_calls_executed,
                                iterations=iteration + 1,
                                mode="coding_cancelled",
                                workspace=workspace,
                                plan_mode=plan_mode,
                                active_plan=active_plan,
                            )
                        last_fc_exc = None
                        break
                    except Exception as fc_exc:
                        last_fc_exc = fc_exc
                        # ReadTimeout не ретраим: llama ещё догенерирует ответ, повтор
                        # бросает успешный write_file в «никуда» (ответ приходит после обрыва).
                        if fc_attempt < 2 and _is_retryable_llm_connect_error(fc_exc):
                            delay = 1.5 * (fc_attempt + 1)
                            log.warning(
                                "Coding agent: connect LLM error on iteration %s attempt %s/%s: %s; retry in %.1fs",
                                iteration + 1,
                                fc_attempt + 1,
                                3,
                                fc_exc or type(fc_exc).__name__,
                                delay,
                            )
                            try:
                                await asyncio.wait_for(cancel_event.wait(), timeout=delay)
                                return CodingLoopResult(
                                    content="Coding agent: остановлено пользователем.",
                                    tool_calls_executed=tool_calls_executed,
                                    iterations=iteration + 1,
                                    mode="coding_cancelled",
                                    workspace=workspace,
                                    plan_mode=plan_mode,
                                    active_plan=active_plan,
                                )
                            except asyncio.TimeoutError:
                                continue
                        raise
                if result is None:
                    raise last_fc_exc or RuntimeError("chat_completion returned no result")
                tool_calls = list(result.tool_calls or [])
                if not tool_calls and result.content:
                    tool_calls = extract_tool_calls_from_content(result.content, skip_fenced=False)
                    if tool_calls:
                        log.info(
                            "Coding agent: iteration %s parsed %s tool_call(s) from content",
                            iteration + 1,
                            len(tool_calls),
                        )
                if result.content:
                    await _emit(
                        event_callback,
                        {
                            "type": "content_delta",
                            "delta": result.content,
                            "timestamp": time.time(),
                        },
                    )
                tool_calls_count = len(tool_calls)
                log.info(
                    "Coding agent: iteration %s chat_completion done tool_calls=%s content_len=%s",
                    iteration + 1,
                    tool_calls_count,
                    len(result.content or "") if hasattr(result, "content") else -1,
                )
                await _emit(
                    event_callback,
                    {
                        "type": "llm_wait_done",
                        "round": iteration + 1,
                        "message": (
                            f"Модель ответила — выполняем tools ({tool_calls_count})…"
                            if tool_calls_count
                            else "Модель ответила"
                        ),
                        "timestamp": time.time(),
                    },
                )
            except Exception as exc:
                log.warning("Coding FC failed: %s", exc)
                if delete_tools_executed > 0:
                    return CodingLoopResult(
                        content="Файл удалён из workspace.",
                        tool_calls_executed=tool_calls_executed,
                        iterations=iteration + 1,
                        mode="coding_delete_ok_after_fc_error",
                        workspace=workspace,
                        plan_mode=plan_mode,
                    )
                if write_tools_executed > 0 and wants_mutate:
                    log.info(
                        "Coding agent: FC failed after %s write tool(s), returning success",
                        write_tools_executed,
                    )
                    return CodingLoopResult(
                        content="Файл записан в workspace.",
                        tool_calls_executed=tool_calls_executed,
                        iterations=iteration + 1,
                        mode="coding_write_ok_after_fc_error",
                        workspace=workspace,
                        plan_mode=plan_mode,
                    )
                if wants_delete and delete_tools_executed == 0:
                    direct = await _execute_direct_delete_fallback(
                        _last_user_message(working),
                        workspace=workspace,
                        plan_mode=plan_mode,
                        event_callback=event_callback,
                        review_mode=effective_review,
                        overlay=overlay if effective_review else None,
                    )
                    if direct:
                        return direct
                if wants_edit and write_tools_executed == 0:
                    direct = await _execute_direct_edit_fallback(
                        _last_user_message(working),
                        workspace=workspace,
                        plan_mode=plan_mode,
                        event_callback=event_callback,
                        messages=working,
                        review_mode=effective_review,
                        overlay=overlay if effective_review else None,
                    )
                    if direct:
                        return direct
                if wants_write and write_tools_executed == 0:
                    direct = await _execute_direct_write_fallback(
                        _last_user_message(working),
                        workspace=workspace,
                        plan_mode=plan_mode,
                        event_callback=event_callback,
                        review_mode=effective_review,
                        overlay=overlay if effective_review else None,
                    )
                    if direct:
                        return direct
                    scaffold = await _execute_json_files_scaffold(
                        _last_user_message(working),
                        provider=provider,
                        model_id=model_id,
                        workspace=workspace,
                        plan_mode=plan_mode,
                        event_callback=event_callback,
                        review_mode=effective_review,
                        overlay=overlay if effective_review else None,
                        temperature=min(0.3, float(temperature or 0.3)),
                        max_tokens=max(int(max_tokens or 4096), 8192),
                        request_extra=req_extra,
                    )
                    if scaffold:
                        return scaffold
                return CodingLoopResult(
                    content=_friendly_fc_error(exc),
                    tool_calls_executed=tool_calls_executed,
                    iterations=iteration + 1,
                    mode="coding_fc_error",
                    workspace=workspace,
                    plan_mode=plan_mode,
                )

            if not tool_calls:
                if wants_delete and delete_tools_executed == 0 and iteration < max_rounds - 1:
                    log.info(
                        "Coding agent: iteration %s no delete tools yet, retry with delete instruction",
                        iteration + 1,
                    )
                    working.append(
                        {
                            "role": "user",
                            "content": (
                                "[Coding agent] The user asked to DELETE a file. "
                                "Call delete_file with the exact path. Do NOT write or edit files. "
                                "If function calling is unavailable, respond ONLY with:\n"
                                '<tool_call>\n{"name": "delete_file", "arguments": {"path": "filename.ext"}}\n</tool_call>'
                            ),
                        }
                    )
                    continue
                if wants_delete and delete_tools_executed == 0:
                    direct = await _execute_direct_delete_fallback(
                        _last_user_message(working),
                        workspace=workspace,
                        plan_mode=plan_mode,
                        event_callback=event_callback,
                        review_mode=effective_review,
                        overlay=overlay if effective_review else None,
                    )
                    if direct:
                        return direct
                    return CodingLoopResult(
                        content=(
                            "Coding agent: файл не удалён — модель не вызвала delete_file. "
                            "Проверьте workspace вручную или повторите запрос."
                        ),
                        tool_calls_executed=tool_calls_executed,
                        iterations=iteration + 1,
                        mode="coding_delete_tool_missing",
                        workspace=workspace,
                        plan_mode=plan_mode,
                    )
                if wants_mutate and write_tools_executed == 0 and _FILE_MUTATION_CLAIM_RE.search(
                    result.content or ""
                ):
                    log.warning(
                        "Coding agent: model claimed file change without tools (iteration %s)",
                        iteration + 1,
                    )
                    if wants_edit:
                        direct = await _execute_direct_edit_fallback(
                            _last_user_message(working),
                            workspace=workspace,
                            plan_mode=plan_mode,
                            event_callback=event_callback,
                            messages=working,
                            review_mode=effective_review,
                            overlay=overlay if effective_review else None,
                        )
                        if direct:
                            return direct
                    if wants_write:
                        direct = await _execute_direct_write_fallback(
                            _last_user_message(working),
                            workspace=workspace,
                            plan_mode=plan_mode,
                            event_callback=event_callback,
                            review_mode=effective_review,
                            overlay=overlay if effective_review else None,
                        )
                        if direct:
                            return direct
                    if iteration < max_rounds - 1:
                        working.append(
                            {
                                "role": "user",
                                "content": (
                                    "[Coding agent] You claimed the file was changed but no tool ran. "
                                    "Call edit_file or write_file now. Do NOT say the file was changed "
                                    "unless the tool succeeded."
                                ),
                            }
                        )
                        continue
                if wants_edit and write_tools_executed == 0 and iteration < max_rounds - 1:
                    log.info(
                        "Coding agent: iteration %s no edit tools yet, retry with edit instruction",
                        iteration + 1,
                    )
                    working.append(
                        {
                            "role": "user",
                            "content": (
                                "[Coding agent] You MUST call edit_file (or write_file) before saying the file changed. "
                                "If function calling is unavailable, respond ONLY with:\n"
                                '<tool_call>\n{"name": "edit_file", "arguments": {"path": "filename.ext", "old_string": "...", "new_string": "..."}}\n</tool_call>'
                            ),
                        }
                    )
                    continue
                if wants_edit and write_tools_executed == 0:
                    direct = await _execute_direct_edit_fallback(
                        _last_user_message(working),
                        workspace=workspace,
                        plan_mode=plan_mode,
                        event_callback=event_callback,
                        messages=working,
                        review_mode=effective_review,
                        overlay=overlay if effective_review else None,
                    )
                    if direct:
                        return direct
                    return CodingLoopResult(
                        content=(
                            "Coding agent: файл не изменён — модель не вызвала edit_file/write_file. "
                            "Проверьте workspace вручную или повторите запрос."
                        ),
                        tool_calls_executed=tool_calls_executed,
                        iterations=iteration + 1,
                        mode="coding_edit_tool_missing",
                        workspace=workspace,
                        plan_mode=plan_mode,
                    )
                if wants_write and write_tools_executed == 0 and iteration < max_rounds - 1:
                    log.info(
                        "Coding agent: iteration %s no write tools yet, retry with stricter instruction",
                        iteration + 1,
                    )
                    working.append(
                        {
                            "role": "user",
                            "content": (
                                "[Coding agent] You MUST call write_file (or edit_file/apply_patch) before saying "
                                "the file exists. Do NOT claim a file was written unless the tool ran successfully. "
                                "If function calling is unavailable, respond ONLY with:\n"
                                '<tool_call>\n{"name": "write_file", "arguments": {"path": "filename.ext", "content": "..."}}\n</tool_call>'
                            ),
                        }
                    )
                    continue
                if wants_write and write_tools_executed == 0:
                    log.warning(
                        "Coding agent: write requested but no write tools executed after %s iteration(s)",
                        iteration + 1,
                    )
                    direct = await _execute_direct_write_fallback(
                        _last_user_message(working),
                        workspace=workspace,
                        plan_mode=plan_mode,
                        event_callback=event_callback,
                        review_mode=effective_review,
                        overlay=overlay if effective_review else None,
                    )
                    if direct:
                        return direct
                    if multi_file_project or wants_write:
                        scaffold = await _execute_json_files_scaffold(
                            _last_user_message(working),
                            provider=provider,
                            model_id=model_id,
                            workspace=workspace,
                            plan_mode=plan_mode,
                            event_callback=event_callback,
                            review_mode=effective_review,
                            overlay=overlay if effective_review else None,
                            temperature=min(0.3, float(temperature or 0.3)),
                            max_tokens=max(int(max_tokens or 4096), 8192),
                            request_extra=req_extra,
                        )
                        if scaffold:
                            log.info(
                                "Coding agent: json files scaffold wrote %s file(s)",
                                scaffold.tool_calls_executed,
                            )
                            return scaffold
                    return CodingLoopResult(
                        content=(
                            "Coding agent: файл не создан — модель не вызвала write_file/edit_file/apply_patch. "
                            "Проверьте папку workspace вручную. Попробуйте повторить запрос или используйте модель "
                            "с поддержкой function calling."
                        ),
                        tool_calls_executed=tool_calls_executed,
                        iterations=iteration + 1,
                        mode="coding_write_tool_missing",
                        workspace=workspace,
                        plan_mode=plan_mode,
                    )
                log.info(
                    "Coding agent: iteration %s no tool_calls, returning plain content (len=%s)",
                    iteration + 1,
                    len(result.content or ""),
                )
                # Multi-file / реализация: описала дерево текстом или рано остановилась — дожимаем write_file.
                if (
                    wants_write
                    and multi_file_project
                    and multi_write_nudges < 3
                    and iteration < max_rounds - 1
                ):
                    multi_write_nudges += 1
                    log.info(
                        "Coding agent: multi-file nudge %s after %s write(s) (iteration %s)",
                        multi_write_nudges,
                        write_tools_executed,
                        iteration + 1,
                    )
                    append_nudge(working, multi_file_continue_nudge(write_tools_executed))
                    continue
                nudge = guard.intent_nudge_message(result.content or "")
                if nudge and iteration < max_rounds - 1:
                    append_nudge(working, nudge)
                    continue
                mode = "coding_write_ok" if write_tools_executed else "coding_native_tools"
                _log_coding_run_summary(
                    workspace=workspace,
                    mode=mode,
                    iterations=iteration + 1,
                    tool_calls_executed=tool_calls_executed,
                    write_tools_executed=write_tools_executed,
                    delete_tools_executed=delete_tools_executed,
                    mutation_notes=mutation_notes,
                    review_mode=effective_review,
                )
                return CodingLoopResult(
                    content=result.content
                    or (
                        f"Записано файлов в workspace: {write_tools_executed}."
                        if write_tools_executed
                        else ""
                    ),
                    tool_calls_executed=tool_calls_executed,
                    iterations=iteration + 1,
                    workspace=workspace,
                    plan_mode=plan_mode,
                    active_plan=active_plan,
                    mode=mode,
                )

            if tool_calls_executed >= max_tool_calls:
                break

            assistant_msg: Dict[str, Any] = {
                "role": "assistant",
                "content": result.content or "",
                "tool_calls": [
                    {
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.name,
                            "arguments": json.dumps(tc.arguments, ensure_ascii=False),
                        },
                    }
                    for tc in tool_calls
                ],
            }
            working.append(assistant_msg)
            round_result = await execute_tool_round(
                tool_calls,
                state=round_state,
                max_tool_calls=max_tool_calls,
            )
            working.extend(round_result.tool_messages)
            tool_calls_executed = round_state.tool_calls_executed
            write_tools_executed = round_state.write_tools_executed
            delete_tools_executed = round_state.delete_tools_executed
            mutation_notes = round_state.mutation_notes
            written_paths = round_state.written_paths
            duplicate_write_hits = round_state.duplicate_write_hits
            active_plan = round_state.active_plan or active_plan
            mkdir_without_write = round_result.mkdir_without_write
            round_only_orient = round_result.round_only_orient
            round_duplicate_write = round_result.round_duplicate_write

            cfg = get_settings()
            coding_cfg = getattr(cfg, "coding_agent", None)
            ctx_max = int(getattr(coding_cfg, "context_max_chars", 120_000) or 120_000)
            working, compacted = compact_tool_history(working, max_chars=ctx_max)
            if compacted:
                log.info(
                    "Coding agent: compacted tool history after iteration %s",
                    iteration + 1,
                )

            if round_result.cancelled or is_cancelled(cancel_event):
                _log_coding_run_summary(
                    workspace=workspace,
                    mode="coding_cancelled",
                    iterations=iteration + 1,
                    tool_calls_executed=tool_calls_executed,
                    write_tools_executed=write_tools_executed,
                    delete_tools_executed=delete_tools_executed,
                    mutation_notes=mutation_notes,
                    review_mode=effective_review,
                )
                return CodingLoopResult(
                    content="Coding agent: остановлено пользователем.",
                    tool_calls_executed=tool_calls_executed,
                    iterations=iteration + 1,
                    mode="coding_cancelled",
                    workspace=workspace,
                    plan_mode=plan_mode,
                    active_plan=active_plan,
                )

            if round_result.ask_user:
                ask_payload = round_result.ask_user
                await _emit(
                    event_callback,
                    {"type": "ask_user", **ask_payload, "timestamp": time.time()},
                )
                return CodingLoopResult(
                    content=str(ask_payload.get("question") or "Выберите вариант:"),
                    tool_calls_executed=tool_calls_executed,
                    iterations=iteration + 1,
                    mode="coding_ask_user",
                    workspace=workspace,
                    plan_mode=plan_mode,
                    pending_ask_user=ask_payload,
                    active_plan=active_plan,
                )

            if mkdir_without_write and write_tools_executed == 0 and (wants_write or multi_file_project):
                append_nudge(working, mkdir_nudge())
            elif (
                round_only_orient
                and write_tools_executed == 0
                and (wants_write or multi_file_project)
                and not plan_mode
            ):
                orient_rounds_without_write += 1
                if orient_rounds_without_write >= 1 and multi_write_nudges < 4:
                    multi_write_nudges += 1
                    log.info(
                        "Coding agent: orient-only nudge %s after %s orient round(s) (iteration %s)",
                        multi_write_nudges,
                        orient_rounds_without_write,
                        iteration + 1,
                    )
                    append_nudge(working, orient_nudge())
            elif (
                (wants_write or multi_file_project)
                and round_duplicate_write
                and multi_write_nudges < 5
                and not plan_mode
            ):
                multi_write_nudges += 1
                log.info(
                    "Coding agent: duplicate-write nudge %s hits=%s paths=%s (iteration %s)",
                    multi_write_nudges,
                    duplicate_write_hits,
                    sorted(written_paths),
                    iteration + 1,
                )
                append_nudge(working, duplicate_write_nudge(written_paths))

            sig = "|".join(
                sorted(
                    f"{tc.name}:{json.dumps(tc.arguments, ensure_ascii=False)[:120]}"
                    for tc in tool_calls
                )
            )
            guard.note_tool_round(sig=sig, has_answer_text=bool((result.content or "").strip()))
            trip, trip_reason = guard.should_trip_breaker()
            if trip:
                log.warning("Coding agent: loop-breaker tripped: %s", trip_reason)
                await _emit(
                    event_callback,
                    {
                        "type": "loop_breaker_triggered",
                        "reason": trip_reason,
                        "timestamp": time.time(),
                    },
                )
                if wants_write and write_tools_executed == 0:
                    append_nudge(
                        working,
                        "No files written yet. Continue with write_file "
                        "for each source file (full code in content).",
                    )
                else:
                    guard.force_answer = True
                    append_nudge(
                        working,
                        "Repeated tool calls without progress. "
                        "STOP using tools and give your best final answer from gathered info.",
                    )
                continue

            if wants_delete and delete_tools_executed > 0:
                log.info(
                    "Coding agent: delete complete after iteration %s, skipping follow-up LLM",
                    iteration + 1,
                )
                _log_coding_run_summary(
                    workspace=workspace,
                    mode="coding_delete_ok",
                    iterations=iteration + 1,
                    tool_calls_executed=tool_calls_executed,
                    write_tools_executed=write_tools_executed,
                    delete_tools_executed=delete_tools_executed,
                    mutation_notes=mutation_notes,
                    review_mode=effective_review,
                )
                return CodingLoopResult(
                    content="Файл удалён из workspace.",
                    tool_calls_executed=tool_calls_executed,
                    iterations=iteration + 1,
                    mode="coding_delete_ok",
                    workspace=workspace,
                    plan_mode=plan_mode,
                    active_plan=active_plan,
                )
            # Ранний выход только для простых «создай один файл».
            # Для проектов/нескольких файлов продолжаем цикл, пока не будут записаны остальные файлы.
            if wants_write and write_tools_executed > 0 and simple_single_write and not multi_file_project:
                log.info(
                    "Coding agent: simple write complete after iteration %s, skipping follow-up LLM",
                    iteration + 1,
                )
                _log_coding_run_summary(
                    workspace=workspace,
                    mode="coding_write_ok",
                    iterations=iteration + 1,
                    tool_calls_executed=tool_calls_executed,
                    write_tools_executed=write_tools_executed,
                    delete_tools_executed=delete_tools_executed,
                    mutation_notes=mutation_notes,
                    review_mode=effective_review,
                )
                return CodingLoopResult(
                    content="Файл записан в workspace.",
                    tool_calls_executed=tool_calls_executed,
                    iterations=iteration + 1,
                    mode="coding_write_ok",
                    workspace=workspace,
                    plan_mode=plan_mode,
                    active_plan=active_plan,
                )

        final = await provider.chat(
            working,
            model_id,
            temperature=temperature,
            max_tokens=max_tokens,
            request_extra=req_extra,
        )
        _log_coding_run_summary(
            workspace=workspace,
            mode="coding_native_tools",
            iterations=max_rounds,
            tool_calls_executed=tool_calls_executed,
            write_tools_executed=write_tools_executed,
            delete_tools_executed=delete_tools_executed,
            mutation_notes=mutation_notes,
            review_mode=effective_review,
        )
        return CodingLoopResult(
            content=final or "",
            tool_calls_executed=tool_calls_executed,
            iterations=max_rounds,
            workspace=workspace,
            plan_mode=plan_mode,
            active_plan=active_plan,
        )


_loop: Optional[CodingAgentLoop] = None


def get_coding_agent_loop() -> CodingAgentLoop:
    global _loop
    if _loop is None:
        _loop = CodingAgentLoop()
    return _loop


def build_coding_system_prompt(
    base_system: Optional[str],
    *,
    workspace: str,
    plan_mode: bool,
    model_path: str,
    approved_plan: Optional[str] = None,
    review_mode: bool = False,
) -> str:
    if plan_mode:
        mode_line = "Mode: PLAN (read-only). Do not edit files or run bash/python."
    else:
        mode_line = (
            "Mode: BUILD. File writes/edits/deletes are staged for user Accept/Reject "
            "(not flushed to disk until Accept); prefer write_file/edit_file/apply_patch/delete_file "
            "over bash redirects."
        )
    parts = [
        CODING_SYSTEM_HINT.strip(),
        mode_line,
        f"Active workspace: `{workspace}`",
        (
            "You already know the workspace path above. Skip get_workspace. "
            "If the folder is non-empty: ls/glob/read_file first, then edit existing files. "
            "If creating new paths: write_file immediately with full contents (never rewrite the same path twice)."
            if not plan_mode
            else "You already know the workspace path above. Skip get_workspace unless unsure."
        ),
    ]
    if plan_mode:
        parts.insert(0, PLAN_MODE_DIRECTIVE.strip())
    elif approved_plan and approved_plan.strip():
        parts.append(build_active_plan_note(approved_plan))
    if base_system and str(base_system).strip():
        parts.append(str(base_system).strip())
    return "\n\n".join(parts)
