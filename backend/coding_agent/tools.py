"""Реализации coding-tools: FS и bash, ограниченные workspace."""

from __future__ import annotations

import asyncio
import difflib
import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.coding_agent.file_guards import (
    is_sensitive_rel_path,
    normalize_rel_path,
    read_file_binary_check,
    sensitive_path_error,
)
from backend.coding_agent.plan_policy import is_tool_allowed, plan_mode_block_message
from backend.coding_agent.workspace import env_with_workspace, resolve_under_workspace, skip_dir_names
from backend.settings.config import get_settings
from backend.settings.logging import get_logger

log = get_logger(__name__)

MAX_READ_CHARS = 120_000
MAX_OUTPUT_CHARS = 40_000
MAX_DIFF_LINES = 400
MAX_GREP_HITS = 200
MAX_LS_ENTRIES = 500

CODING_SYSTEM_HINT = """\
You are a coding agent working inside a local workspace folder.
Rules:
- The Active workspace path is already given below — do NOT call get_workspace more than once (usually skip it).
- If the workspace is non-empty: use ls/glob/read_file first, then edit_file/apply_patch on existing files.
  If creating something new: write_file only for paths that do not already exist (or that you must replace).
- Prefer ls/glob/grep/read_file only when you need to inspect existing code before edits.
- Use edit_file / apply_patch / write_file for code changes; use delete_file to remove files.
- Avoid bash mkdir/redirects/heredocs for creating project files — write_file creates parent folders.
- Paths may be relative to the workspace or absolute but MUST stay inside it.
- In Plan mode you can only inspect (read/search); propose a plan, do not mutate files or run bash.
- In BUILD, file writes/edits/deletes are staged for user Accept/Reject (not flushed to disk yet).
  Prefer dedicated file tools over bash for edits so the user can review diffs.
- Keep tool outputs concise; do not dump huge files unless necessary.
- For multi-file projects: call write_file for EVERY source file with FULL real code in the same run.
  Do NOT stop after only creating a folder / todowrite / a single stub file.
  Never rewrite the same path twice in one run — each path once, then the next new file.
  Use folder/file names from the user request (do not invent a fixed project name).
  Do NOT only describe the structure in chat — create the files via write_file first, then briefly summarize.
"""

# Overlay value None means "staged delete".
FileOverlay = Dict[str, Optional[str]]


def _ws_path(workspace: str) -> Path:
    return Path(workspace).resolve(strict=False)


def _rel_of(workspace: str, path: Path) -> str:
    return path.relative_to(_ws_path(workspace)).as_posix()


def _overlay_get(overlay: Optional[FileOverlay], rel: str) -> tuple[bool, Optional[str]]:
    """Returns (hit, content). hit=True and content=None means deleted."""
    if overlay is None or rel not in overlay:
        return False, None
    return True, overlay[rel]


def _read_text_resolved(
    workspace: str,
    path: Path,
    overlay: Optional[FileOverlay],
) -> tuple[str, str]:
    rel = _rel_of(workspace, path)
    hit, content = _overlay_get(overlay, rel)
    if hit:
        if content is None:
            raise FileNotFoundError(f"Staged delete: {rel}")
        return content, rel
    if not path.exists():
        raise FileNotFoundError(f"Не найдено: {rel}")
    return path.read_text(encoding="utf-8", errors="replace"), rel


def openai_tool_schemas() -> List[Dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": "get_workspace",
                "description": "Return the absolute path of the active workspace folder.",
                "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
            },
        },
        {
            "type": "function",
            "function": {
                "name": "ls",
                "description": "List files and directories under a path (relative to workspace).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {"type": "string", "description": "Directory path (default: workspace root)"},
                    },
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "glob",
                "description": "Find files by glob pattern under workspace (supports **).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "pattern": {"type": "string", "description": "Glob pattern, e.g. **/*.py"},
                        "path": {"type": "string", "description": "Optional subdirectory to search in"},
                    },
                    "required": ["pattern"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "grep",
                "description": "Search file contents with a regex pattern under workspace.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "pattern": {"type": "string"},
                        "path": {"type": "string", "description": "File or directory to search"},
                        "glob": {"type": "string", "description": "Optional filename glob filter"},
                        "case_insensitive": {"type": "boolean"},
                    },
                    "required": ["pattern"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "read_file",
                "description": (
                    "Read a text file from the workspace. Use offset/limit for large files; "
                    "if next_offset is returned, call again to continue."
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {"type": "string"},
                        "offset": {
                            "type": "integer",
                            "description": "1-based start line (default 1)",
                        },
                        "limit": {
                            "type": "integer",
                            "description": "Max lines to return (default: remaining / cap)",
                        },
                    },
                    "required": ["path"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "write_file",
                "description": "Create or overwrite a text file in the workspace.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {"type": "string"},
                        "content": {"type": "string"},
                    },
                    "required": ["path", "content"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "delete_file",
                "description": "Delete a file from the workspace.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {"type": "string"},
                    },
                    "required": ["path"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "edit_file",
                "description": "Replace exact old_string with new_string in a file.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": {"type": "string"},
                        "old_string": {"type": "string"},
                        "new_string": {"type": "string"},
                        "replace_all": {"type": "boolean"},
                    },
                    "required": ["path", "old_string", "new_string"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "apply_patch",
                "description": (
                    "Apply a multi-file patch. Sections: *** Add File: path, *** Update File: path, "
                    "*** Delete File: path. For Update, include <<<<<<< SEARCH / ======= / >>>>>>> REPLACE blocks."
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "patch": {"type": "string"},
                    },
                    "required": ["patch"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "python",
                "description": "Run Python code in isolated mode (-I) with cwd set to the workspace.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "code": {"type": "string"},
                        "timeout_sec": {"type": "integer"},
                    },
                    "required": ["code"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "ask_user",
                "description": "Ask the user a multiple-choice question and wait for their answer.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "question": {"type": "string"},
                        "options": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "label": {"type": "string"},
                                    "description": {"type": "string"},
                                },
                                "required": ["label"],
                            },
                        },
                        "multi": {"type": "boolean"},
                    },
                    "required": ["question", "options"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "update_plan",
                "description": "Update the active approved plan checklist (mark steps done or revise).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "plan": {"type": "string", "description": "Full markdown checklist"},
                    },
                    "required": ["plan"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "bash",
                "description": "Run a shell command with cwd set to the workspace. Not sandboxed beyond cwd.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "command": {"type": "string"},
                        "timeout_sec": {"type": "integer"},
                    },
                    "required": ["command"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "delegate_task",
                "description": (
                    "Delegate a focused coding subtask to a short in-process subagent "
                    "(depth 1). Prefer for isolated multi-file slices; do not nest."
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "prompt": {
                            "type": "string",
                            "description": "Full instructions for the subagent",
                        },
                    },
                    "required": ["prompt"],
                    "additionalProperties": False,
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "todowrite",
                "description": "Write a short JSON todo list for tracking multi-step work.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "todos": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "id": {"type": "string"},
                                    "content": {"type": "string"},
                                    "status": {
                                        "type": "string",
                                        "enum": ["pending", "in_progress", "completed", "cancelled"],
                                    },
                                },
                                "required": ["content", "status"],
                            },
                        },
                    },
                    "required": ["todos"],
                    "additionalProperties": False,
                },
            },
        },
    ]


def _truncate(text: str, limit: int = MAX_OUTPUT_CHARS) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + f"\n… truncated at {limit} chars"


def _unified_diff(old: str, new: str, path: str) -> str:
    old_lines = old.splitlines()
    new_lines = new.splitlines()
    label = path or "file"
    diff_lines = list(
        difflib.unified_diff(
            old_lines,
            new_lines,
            fromfile=f"a/{label}",
            tofile=f"b/{label}",
            lineterm="",
        )
    )
    if len(diff_lines) > MAX_DIFF_LINES:
        diff_lines = diff_lines[:MAX_DIFF_LINES] + [f"… diff truncated at {MAX_DIFF_LINES} lines"]
    return "\n".join(diff_lines)


def _diff_stats(old: str, new: str) -> Dict[str, int]:
    old_lines = old.splitlines()
    new_lines = new.splitlines()
    added = removed = 0
    for line in difflib.unified_diff(old_lines, new_lines, lineterm=""):
        if line.startswith("+++") or line.startswith("---") or line.startswith("@@"):
            continue
        if line.startswith("+"):
            added += 1
        elif line.startswith("-"):
            removed += 1
    return {
        "lines_added": added,
        "lines_removed": removed,
        "bytes_before": len(old.encode("utf-8")),
        "bytes_after": len(new.encode("utf-8")),
    }


def _tool_ok(text: str, **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ok": True, "output": _truncate(text)}
    out.update(extra)
    return out


def _tool_err(msg: str) -> Dict[str, Any]:
    return {"ok": False, "error": msg, "output": msg}


def _arg_path(args: Dict[str, Any]) -> Optional[str]:
    raw = args.get("path")
    if raw is None:
        return None
    text = str(raw).strip().replace("\\", "/")
    return text or None


def _log_tool_outcome(
    tool: str,
    *,
    workspace: str,
    plan_mode: bool,
    review_mode: bool,
    args: Dict[str, Any],
    result: Dict[str, Any],
    duration_ms: int,
) -> None:
    path = result.get("path") or _arg_path(args)
    ok = bool(result.get("ok"))
    staged = bool(result.get("staged"))
    created = result.get("created")
    changed = result.get("changed")
    action = result.get("action")
    lines_added = result.get("lines_added")
    lines_removed = result.get("lines_removed")
    bytes_after = result.get("bytes_after")
    staged_files = result.get("staged_files")
    file_count = len(staged_files) if isinstance(staged_files, list) else None
    level = log.info if ok else log.warning
    level(
        "coding tool end tool=%s ok=%s staged=%s created=%s changed=%s action=%s "
        "path=%s files=%s +%s/-%s bytes=%s duration_ms=%s plan=%s review=%s workspace=%s err=%s",
        tool,
        ok,
        staged,
        created,
        changed,
        action,
        path,
        file_count,
        lines_added,
        lines_removed,
        bytes_after,
        duration_ms,
        plan_mode,
        review_mode,
        workspace,
        (result.get("error") or "")[:200] if not ok else "",
    )


async def execute_coding_tool(
    name: str,
    arguments: Dict[str, Any],
    *,
    workspace: str,
    plan_mode: bool = False,
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
    cancel_event: Optional[asyncio.Event] = None,
) -> Dict[str, Any]:
    tool = str(name or "").strip()
    if not is_tool_allowed(tool, plan_mode=plan_mode):
        blocked = _tool_err(plan_mode_block_message(tool))
        log.info(
            "coding tool blocked tool=%s plan_mode=%s workspace=%s",
            tool,
            plan_mode,
            workspace,
        )
        return blocked

    args = arguments if isinstance(arguments, dict) else {}
    started = time.perf_counter()
    log.info(
        "coding tool start tool=%s path=%s plan=%s review=%s workspace=%s arg_keys=%s",
        tool,
        _arg_path(args),
        plan_mode,
        review_mode,
        workspace,
        sorted(args.keys()),
    )
    try:
        if tool == "get_workspace":
            result = _tool_ok(workspace)
        elif tool == "ls":
            result = await asyncio.to_thread(_do_ls, workspace, args)
        elif tool == "glob":
            result = await asyncio.to_thread(_do_glob, workspace, args)
        elif tool == "grep":
            result = await asyncio.to_thread(_do_grep, workspace, args)
        elif tool == "read_file":
            result = await asyncio.to_thread(_do_read_file, workspace, args, overlay)
        elif tool == "write_file":
            result = await asyncio.to_thread(
                _do_write_file, workspace, args, review_mode, overlay
            )
        elif tool == "delete_file":
            result = await asyncio.to_thread(
                _do_delete_file, workspace, args, review_mode, overlay
            )
        elif tool == "edit_file":
            result = await asyncio.to_thread(
                _do_edit_file, workspace, args, review_mode, overlay
            )
        elif tool == "apply_patch":
            result = await asyncio.to_thread(
                _do_apply_patch, workspace, args, review_mode, overlay
            )
        elif tool == "bash":
            result = await _do_bash(workspace, args, cancel_event=cancel_event)
        elif tool == "python":
            result = await _do_python(workspace, args, cancel_event=cancel_event)
        elif tool == "ask_user":
            result = _do_ask_user(args)
        elif tool == "update_plan":
            result = _do_update_plan(args)
        elif tool == "todowrite":
            todos = args.get("todos") or []
            result = _tool_ok(json.dumps(todos, ensure_ascii=False, indent=2), todos=todos)
        elif tool == "delegate_task":
            result = _tool_err(
                "delegate_task is handled by the coding loop executor; retry via agent tools"
            )
        else:
            result = _tool_err(f"Unknown tool: {tool}")
    except Exception as exc:
        log.warning("coding tool %s failed: %s", tool, exc)
        result = _tool_err(str(exc))

    duration_ms = int((time.perf_counter() - started) * 1000)
    if not isinstance(result, dict):
        result = {"ok": False, "error": "bad result"}
    _log_tool_outcome(
        tool,
        workspace=workspace,
        plan_mode=plan_mode,
        review_mode=review_mode,
        args=args,
        result=result,
        duration_ms=duration_ms,
    )
    return result


def _do_ls(workspace: str, args: Dict[str, Any]) -> Dict[str, Any]:
    path = resolve_under_workspace(workspace, args.get("path") or ".", must_exist=True)
    if not path.is_dir():
        return _tool_err(f"Not a directory: {path}")
    skip = skip_dir_names()
    entries: List[str] = []
    for child in sorted(path.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
        if child.name in skip:
            continue
        suffix = "/" if child.is_dir() else ""
        entries.append(f"{child.name}{suffix}")
        if len(entries) >= MAX_LS_ENTRIES:
            entries.append("… truncated")
            break
    rel = path.relative_to(Path(workspace).resolve()) if path != Path(workspace).resolve() else Path(".")
    return _tool_ok(f"{rel.as_posix()}/\n" + "\n".join(entries) if entries else f"{rel.as_posix()}/\n(empty)")


def _glob_to_regex(pat: str) -> re.Pattern:
    i, n, out = 0, len(pat.replace("\\", "/")), []
    pat = pat.replace("\\", "/")
    while i < n:
        if pat[i : i + 3] == "**/":
            out.append("(?:[^/]+/)*")
            i += 3
        elif pat[i : i + 2] == "**":
            out.append(".*")
            i += 2
        elif pat[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pat[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pat[i]))
            i += 1
    return re.compile("^" + "".join(out) + "$")


def _do_glob(workspace: str, args: Dict[str, Any]) -> Dict[str, Any]:
    pattern = str(args.get("pattern") or "").strip()
    if not pattern:
        return _tool_err("pattern required")
    root = resolve_under_workspace(workspace, args.get("path") or ".", must_exist=True)
    if not root.is_dir():
        return _tool_err(f"Not a directory: {root}")
    rx = _glob_to_regex(pattern.lstrip("/"))
    skip = skip_dir_names()
    hits: List[str] = []
    ws = Path(workspace).resolve()
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        base = Path(dirpath)
        for name in filenames:
            full = base / name
            try:
                rel = full.resolve().relative_to(ws).as_posix()
            except ValueError:
                continue
            if rx.match(rel) or rx.match(name):
                hits.append(rel)
                if len(hits) >= 200:
                    return _tool_ok("\n".join(hits) + "\n… truncated")
    return _tool_ok("\n".join(hits) if hits else "(no matches)")


def _do_grep(workspace: str, args: Dict[str, Any]) -> Dict[str, Any]:
    pattern = str(args.get("pattern") or "")
    if not pattern:
        return _tool_err("pattern required")
    flags = re.IGNORECASE if args.get("case_insensitive") else 0
    try:
        rx = re.compile(pattern, flags)
    except re.error as exc:
        return _tool_err(f"Invalid regex: {exc}")

    target = resolve_under_workspace(workspace, args.get("path") or ".", must_exist=True)
    file_glob = str(args.get("glob") or "").strip()
    file_rx = _glob_to_regex(file_glob) if file_glob else None
    skip = skip_dir_names()
    ws = Path(workspace).resolve()
    hits: List[str] = []

    def _scan_file(fp: Path) -> None:
        nonlocal hits
        if file_rx and not file_rx.match(fp.name) and not file_rx.match(fp.as_posix()):
            return
        try:
            text = fp.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return
        try:
            rel = fp.resolve().relative_to(ws).as_posix()
        except ValueError:
            return
        for i, line in enumerate(text.splitlines(), 1):
            if rx.search(line):
                clipped = line if len(line) <= 400 else line[:400] + "…"
                hits.append(f"{rel}:{i}:{clipped}")
                if len(hits) >= MAX_GREP_HITS:
                    return

    if target.is_file():
        _scan_file(target)
    else:
        for dirpath, dirnames, filenames in os.walk(target):
            dirnames[:] = [d for d in dirnames if d not in skip]
            for name in filenames:
                _scan_file(Path(dirpath) / name)
                if len(hits) >= MAX_GREP_HITS:
                    break
            if len(hits) >= MAX_GREP_HITS:
                break

    suffix = "\n… truncated" if len(hits) >= MAX_GREP_HITS else ""
    return _tool_ok(("\n".join(hits) if hits else "(no matches)") + suffix)


def _do_read_file(
    workspace: str,
    args: Dict[str, Any],
    overlay: Optional[FileOverlay] = None,
) -> Dict[str, Any]:
    # must_exist=False so staged-only files (in overlay) can be read
    path = resolve_under_workspace(workspace, args.get("path"), must_exist=False)
    rel_guess = str(args.get("path") or "").replace("\\", "/").strip()
    if is_sensitive_rel_path(rel_guess):
        return _tool_err(sensitive_path_error(rel_guess))
    try:
        rel_early = path.relative_to(_ws_path(workspace)).as_posix()
    except Exception:
        rel_early = normalize_rel_path(rel_guess)
    hit, _ = _overlay_get(overlay, rel_early)
    # Binary check only for on-disk files (overlay всегда текст).
    if not hit and path.exists() and path.is_file():
        bin_err = read_file_binary_check(path)
        if bin_err:
            return _tool_err(bin_err)
    try:
        text, rel = _read_text_resolved(workspace, path, overlay)
    except FileNotFoundError as exc:
        return _tool_err(str(exc))
    except OSError as exc:
        return _tool_err(str(exc))
    if is_sensitive_rel_path(rel):
        return _tool_err(sensitive_path_error(rel))
    if overlay is None and not path.is_file():
        return _tool_err(f"Not a file: {path}")
    lines = text.splitlines()
    total_lines = len(lines)
    offset = int(args.get("offset") or 1)
    if offset < 1:
        offset = 1
    default_limit = 400
    if args.get("limit") is None:
        limit = min(default_limit, max(0, total_lines - offset + 1))
    else:
        limit = max(1, int(args.get("limit")))
    start = offset - 1
    end = min(total_lines, start + limit)
    sliced = lines[start:end]
    kept: List[str] = []
    used = 0
    header = f"# {rel}\n"
    budget = max(1024, MAX_READ_CHARS - len(header))
    for i, line in enumerate(sliced):
        numbered = f"{start + i + 1}|{line}"
        extra = len(numbered) + (1 if kept else 0)
        if kept and used + extra > budget:
            break
        if not kept and extra > budget:
            kept.append(numbered[:budget])
            used = budget
            break
        kept.append(numbered)
        used += extra
    lines_returned = len(kept)
    next_offset = offset + lines_returned if (start + lines_returned) < total_lines else None
    truncated = next_offset is not None
    body = "\n".join(kept) if kept else "(empty)"
    note = ""
    if truncated and next_offset is not None:
        note = (
            f"\n… truncated: showing lines {offset}-{offset + lines_returned - 1} "
            f"of {total_lines}. Call read_file again with offset={next_offset}."
        )
    out = f"{header}{body}{note}"
    return _tool_ok(
        out,
        path=rel,
        offset=offset,
        lines_returned=lines_returned,
        total_lines=total_lines,
        next_offset=next_offset,
        truncated=truncated,
    )


def _do_write_file(
    workspace: str,
    args: Dict[str, Any],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
) -> Dict[str, Any]:
    path = resolve_under_workspace(workspace, args.get("path"))
    content = args.get("content")
    if content is None:
        return _tool_err("content required")
    rel = _rel_of(workspace, path)
    if is_sensitive_rel_path(rel):
        return _tool_err(sensitive_path_error(rel))
    hit, ov = _overlay_get(overlay, rel)
    existed = (hit and ov is not None) or path.exists()
    if hit and ov is not None:
        old = ov
    elif path.exists():
        old = path.read_text(encoding="utf-8", errors="replace")
    else:
        old = ""
    new = str(content)
    stats = _diff_stats(old, new)
    created = not existed
    changed = old != new
    diff = _unified_diff(old, new, rel)
    meta = {
        "path": rel,
        "action": "write",
        "created": created,
        "changed": changed,
        **stats,
    }
    log.info(
        "coding write_file path=%s created=%s changed=%s +%s/-%s review=%s workspace=%s",
        rel,
        created,
        changed,
        stats["lines_added"],
        stats["lines_removed"],
        review_mode,
        workspace,
    )
    if review_mode:
        if overlay is not None:
            overlay[rel] = new
        return _tool_ok(
            f"Staged write {rel} (pending user approval)\n{diff}",
            staged=True,
            content=new,
            old_content=old,
            diff=diff,
            **meta,
        )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(new, encoding="utf-8")
    # content — для live-preview в UI (file_change), даже при auto-apply на диск
    return _tool_ok(
        f"Wrote {rel}\n{diff}",
        diff=diff,
        content=new,
        old_content=old,
        **meta,
    )


def _do_delete_file(
    workspace: str,
    args: Dict[str, Any],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
) -> Dict[str, Any]:
    path = resolve_under_workspace(workspace, args.get("path"), must_exist=False)
    rel = _rel_of(workspace, path)
    if is_sensitive_rel_path(rel):
        return _tool_err(sensitive_path_error(rel))
    hit, ov = _overlay_get(overlay, rel)
    exists = hit or path.exists()
    if hit and ov is None:
        return _tool_err(f"Already staged delete: {rel}")
    if not exists:
        return _tool_err(f"Не найдено: {rel}")
    if path.exists() and path.is_dir() and not hit:
        return _tool_err(f"Not a file: {path}")
    old = ov if hit and ov is not None else (
        path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""
    )
    stats = _diff_stats(old, "")
    diff = _unified_diff(old, "", rel)
    meta = {
        "path": rel,
        "action": "delete",
        "created": False,
        "changed": True,
        **stats,
    }
    log.info(
        "coding delete_file path=%s review=%s workspace=%s bytes_before=%s",
        rel,
        review_mode,
        workspace,
        stats["bytes_before"],
    )
    if review_mode:
        if overlay is not None:
            overlay[rel] = None
        return _tool_ok(
            f"Staged delete {rel} (pending user approval)",
            staged=True,
            content=None,
            old_content=old,
            diff=diff,
            **meta,
        )
    if not path.exists():
        return _tool_err(f"Не найдено: {rel}")
    if path.is_dir():
        return _tool_err(f"Not a file: {path}")
    path.unlink()
    return _tool_ok(f"Deleted {rel}", diff=diff, **meta)


def _do_edit_file(
    workspace: str,
    args: Dict[str, Any],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
) -> Dict[str, Any]:
    path = resolve_under_workspace(workspace, args.get("path"), must_exist=False)
    old_s = args.get("old_string", "")
    new_s = args.get("new_string", "")
    replace_all = bool(args.get("replace_all", False))
    if old_s == "":
        return _tool_err("old_string required (use write_file to create)")
    if old_s == new_s:
        return _tool_err("old_string and new_string are identical")
    try:
        original, rel = _read_text_resolved(workspace, path, overlay)
    except FileNotFoundError as exc:
        return _tool_err(str(exc))
    except OSError as exc:
        return _tool_err(str(exc))
    if is_sensitive_rel_path(rel):
        return _tool_err(sensitive_path_error(rel))
    count = original.count(old_s)
    if count == 0:
        return _tool_err("old_string not found in file")
    if count > 1 and not replace_all:
        return _tool_err(f"old_string found {count} times; set replace_all=true or make it unique")
    updated = original.replace(old_s, str(new_s)) if replace_all else original.replace(old_s, str(new_s), 1)
    stats = _diff_stats(original, updated)
    diff = _unified_diff(original, updated, rel)
    meta = {
        "path": rel,
        "action": "edit",
        "created": False,
        "changed": original != updated,
        "replacements": count if replace_all else 1,
        **stats,
    }
    log.info(
        "coding edit_file path=%s changed=%s +%s/-%s replacements=%s review=%s workspace=%s",
        rel,
        meta["changed"],
        stats["lines_added"],
        stats["lines_removed"],
        meta["replacements"],
        review_mode,
        workspace,
    )
    if review_mode:
        if overlay is not None:
            overlay[rel] = updated
        return _tool_ok(
            f"Staged edit {rel} (pending user approval)\n{diff}",
            staged=True,
            content=updated,
            old_content=original,
            diff=diff,
            **meta,
        )
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(updated, encoding="utf-8")
    return _tool_ok(
        f"Edited {rel}\n{diff}",
        diff=diff,
        content=updated,
        old_content=original,
        **meta,
    )


_SEARCH_RE = re.compile(
    r"<<<<<<< SEARCH\n(.*?)\n=======\n(.*?)\n>>>>>>> REPLACE",
    re.DOTALL,
)


def _do_apply_patch(
    workspace: str,
    args: Dict[str, Any],
    review_mode: bool = False,
    overlay: Optional[FileOverlay] = None,
) -> Dict[str, Any]:
    patch = str(args.get("patch") or "")
    if not patch.strip():
        return _tool_err("patch required")

    lines = patch.replace("\r\n", "\n").split("\n")
    results: List[str] = []
    staged_files: List[Dict[str, Any]] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith("*** Add File:"):
            rel = line[len("*** Add File:") :].strip()
            i += 1
            content_lines: List[str] = []
            while i < len(lines) and not lines[i].startswith("*** "):
                content_lines.append(lines[i])
                i += 1
            new = "\n".join(content_lines) + ("\n" if content_lines else "")
            path = resolve_under_workspace(workspace, rel)
            if review_mode:
                if overlay is not None:
                    overlay[rel] = new
                diff = _unified_diff("", new, rel)
                staged_files.append(
                    {
                        "path": rel,
                        "action": "write",
                        "content": new,
                        "old_content": "",
                        "diff": diff,
                    }
                )
                results.append(f"Staged add {rel} (pending user approval)\n{diff}")
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(new, encoding="utf-8")
                results.append(f"Added {rel}")
            continue
        if line.startswith("*** Delete File:"):
            rel = line[len("*** Delete File:") :].strip()
            path = resolve_under_workspace(workspace, rel, must_exist=False)
            try:
                old, _ = _read_text_resolved(workspace, path, overlay)
            except FileNotFoundError as exc:
                return _tool_err(str(exc))
            if review_mode:
                if overlay is not None:
                    overlay[rel] = None
                diff = _unified_diff(old, "", rel)
                staged_files.append(
                    {
                        "path": rel,
                        "action": "delete",
                        "content": None,
                        "old_content": old,
                        "diff": diff,
                    }
                )
                results.append(f"Staged delete {rel} (pending user approval)")
            else:
                if not path.exists() or path.is_dir():
                    return _tool_err(f"Cannot delete: {rel}")
                path.unlink()
                results.append(f"Deleted {rel}")
            i += 1
            continue
        if line.startswith("*** Update File:"):
            rel = line[len("*** Update File:") :].strip()
            i += 1
            block_lines: List[str] = []
            while i < len(lines) and not lines[i].startswith("*** "):
                block_lines.append(lines[i])
                i += 1
            block = "\n".join(block_lines)
            path = resolve_under_workspace(workspace, rel, must_exist=False)
            try:
                original, _ = _read_text_resolved(workspace, path, overlay)
            except FileNotFoundError as exc:
                return _tool_err(str(exc))
            updated = original
            matches = list(_SEARCH_RE.finditer(block))
            if not matches:
                return _tool_err(f"Update {rel}: no SEARCH/REPLACE blocks")
            for m in matches:
                old_s, new_s = m.group(1), m.group(2)
                if old_s not in updated:
                    return _tool_err(f"Update {rel}: SEARCH block not found")
                updated = updated.replace(old_s, new_s, 1)
            diff = _unified_diff(original, updated, rel)
            if review_mode:
                if overlay is not None:
                    overlay[rel] = updated
                staged_files.append(
                    {
                        "path": rel,
                        "action": "edit",
                        "content": updated,
                        "old_content": original,
                        "diff": diff,
                    }
                )
                results.append(f"Staged update {rel} (pending user approval)\n{diff}")
            else:
                path.write_text(updated, encoding="utf-8")
                results.append(f"Updated {rel}\n{diff}")
            continue
        i += 1

    if not results:
        return _tool_err("No patch sections found (*** Add/Update/Delete File:)")
    touched = []
    for item in staged_files:
        if isinstance(item, dict) and item.get("path"):
            touched.append(str(item["path"]))
    if not touched:
        for line in results:
            # "Added path", "Updated path", "Deleted path", "Staged ..."
            m = re.match(r"^(?:Staged\s+)?(?:add|Added|Updated|Deleted|delete)\s+(\S+)", line)
            if m:
                touched.append(m.group(1))
    log.info(
        "coding apply_patch ok files=%s count=%s review=%s workspace=%s",
        touched,
        len(touched),
        review_mode,
        workspace,
    )
    extra: Dict[str, Any] = {
        "action": "patch",
        "changed": True,
        "paths": touched,
        "path": touched[0] if len(touched) == 1 else None,
    }
    if review_mode and staged_files:
        extra.update({"staged": True, "staged_files": staged_files})
    return _tool_ok("\n\n".join(results), **extra)


async def _await_proc(
    proc: asyncio.subprocess.Process,
    *,
    timeout: float,
    cancel_event: Optional[asyncio.Event] = None,
) -> tuple[Optional[bytes], Optional[bytes], Optional[str]]:
    """Ждать communicate с timeout и cancel; при отмене/таймауте kill. err_tag или (out, err, None)."""
    comm = asyncio.create_task(proc.communicate())
    waiters: set[asyncio.Task] = {comm}
    cancel_t: Optional[asyncio.Task] = None
    if cancel_event is not None:
        cancel_t = asyncio.create_task(cancel_event.wait())
        waiters.add(cancel_t)
    done, pending = await asyncio.wait(
        waiters,
        timeout=timeout,
        return_when=asyncio.FIRST_COMPLETED,
    )
    for task in pending:
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass
    if cancel_t is not None and cancel_t in done and cancel_event is not None and cancel_event.is_set():
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        return None, None, "cancelled"
    if comm not in done:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        return None, None, "timeout"
    out_b, err_b = comm.result()
    return out_b, err_b, None


def _proc_output_limit() -> int:
    cfg = get_settings()
    coding = getattr(cfg, "coding_agent", None)
    return int(getattr(coding, "bash_max_output_chars", MAX_OUTPUT_CHARS) or MAX_OUTPUT_CHARS)


async def _do_python(
    workspace: str,
    args: Dict[str, Any],
    *,
    cancel_event: Optional[asyncio.Event] = None,
) -> Dict[str, Any]:
    code = str(args.get("code") or "").strip()
    if not code:
        return _tool_err("code required")
    cfg = get_settings()
    coding = getattr(cfg, "coding_agent", None)
    default_timeout = int(getattr(coding, "python_timeout_sec", 60) or 60)
    timeout = int(args.get("timeout_sec") or default_timeout)
    timeout = max(1, min(timeout, 600))

    create = asyncio.create_subprocess_exec(
        sys.executable,
        "-I",
        "-c",
        code,
        cwd=workspace,
        env=env_with_workspace(workspace),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    proc = await create
    out_b, err_b, tag = await _await_proc(proc, timeout=timeout, cancel_event=cancel_event)
    if tag == "cancelled":
        return _tool_err("Python cancelled by user")
    if tag == "timeout":
        return _tool_err(f"Python timed out after {timeout}s")

    out = (out_b or b"").decode("utf-8", errors="replace")
    err = (err_b or b"").decode("utf-8", errors="replace")
    code_rc = proc.returncode or 0
    body = out
    if err:
        body += (("\n" if body else "") + f"[stderr]\n{err}")
    body = body or "(no output)"
    return {
        "ok": code_rc == 0,
        "exit_code": code_rc,
        "output": _truncate(body, _proc_output_limit()),
        "error": None if code_rc == 0 else f"exit_code={code_rc}",
    }


def _do_ask_user(args: Dict[str, Any]) -> Dict[str, Any]:
    question = str(args.get("question") or "").strip()
    options_raw = args.get("options") or []
    multi = bool(args.get("multi"))
    options: List[Dict[str, str]] = []
    for opt in options_raw:
        if isinstance(opt, dict):
            label = str(opt.get("label") or "").strip()
            descr = str(opt.get("description") or "").strip()
        elif isinstance(opt, str):
            label, descr = opt.strip(), ""
        else:
            continue
        if label:
            options.append({"label": label, "description": descr})
    if not question or len(options) < 2:
        return _tool_err("ask_user needs question and at least 2 options")
    options = options[:6]
    payload = {"question": question, "options": options, "multi": multi}
    labels = ", ".join(o["label"] for o in options)
    return {
        "ok": True,
        "ask_user": payload,
        "output": f"Asked the user: {question}\nOptions: {labels}",
        "await_user": True,
    }


def _do_update_plan(args: Dict[str, Any]) -> Dict[str, Any]:
    plan = str(args.get("plan") or "").strip()
    if not plan:
        return _tool_err("plan required")
    plan = plan[:8192]
    done = plan.count("- [x]") + plan.count("- [X]")
    total = done + plan.count("- [ ]")
    return {
        "ok": True,
        "plan_update": {"plan": plan},
        "output": f"Plan updated ({done}/{total} steps complete)." if total else "Plan updated.",
    }


async def _do_bash(
    workspace: str,
    args: Dict[str, Any],
    *,
    cancel_event: Optional[asyncio.Event] = None,
) -> Dict[str, Any]:
    command = str(args.get("command") or "").strip()
    if not command:
        return _tool_err("command required")
    cfg = get_settings()
    coding = getattr(cfg, "coding_agent", None)
    default_timeout = int(getattr(coding, "bash_timeout_sec", 60) or 60)
    timeout = int(args.get("timeout_sec") or default_timeout)
    timeout = max(1, min(timeout, 600))

    shell = os.environ.get("COMSPEC") if os.name == "nt" else "/bin/bash"
    if os.name == "nt":
        create = asyncio.create_subprocess_exec(
            shell,
            "/c",
            command,
            cwd=workspace,
            env=env_with_workspace(workspace),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    else:
        create = asyncio.create_subprocess_exec(
            shell,
            "-lc",
            command,
            cwd=workspace,
            env=env_with_workspace(workspace),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

    proc = await create
    out_b, err_b, tag = await _await_proc(proc, timeout=timeout, cancel_event=cancel_event)
    if tag == "cancelled":
        return _tool_err("Command cancelled by user")
    if tag == "timeout":
        return _tool_err(f"Command timed out after {timeout}s")

    out = (out_b or b"").decode("utf-8", errors="replace")
    err = (err_b or b"").decode("utf-8", errors="replace")
    code = proc.returncode or 0
    body = ""
    if out:
        body += out
    if err:
        body += (("\n" if body else "") + f"[stderr]\n{err}")
    body = body or "(no output)"
    return {
        "ok": code == 0,
        "exit_code": code,
        "output": _truncate(body, _proc_output_limit()),
        "error": None if code == 0 else f"exit_code={code}",
    }


def format_tool_result_for_llm(result: Dict[str, Any]) -> str:
    if result.get("ok"):
        return str(result.get("output") or "")
    err = result.get("error") or "tool failed"
    out = result.get("output")
    out_s = str(out).strip() if out is not None else ""
    if out_s and out_s != "(no output)":
        return f"ERROR: {err}\n{out_s}"
    return f"ERROR: {err}"
