"""HTTP-friendly filesystem browse helpers for coding workspace UI."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.coding_agent.workspace import resolve_under_workspace, skip_dir_names, validate_workspace

MAX_LIST_ENTRIES = 1000
MAX_READ_CHARS = 500_000
BINARY_SNIFF_BYTES = 8192


def _rel_posix(workspace: Path, path: Path) -> str:
    try:
        rel = path.resolve(strict=False).relative_to(workspace.resolve(strict=False))
    except ValueError as exc:
        raise ValueError("Путь вне workspace") from exc
    text = rel.as_posix()
    return "." if text in ("", ".") else text


def _is_probably_binary(path: Path) -> bool:
    try:
        chunk = path.read_bytes()[:BINARY_SNIFF_BYTES]
    except OSError:
        return True
    if b"\x00" in chunk:
        return True
    return False


def resolve_workspace_or_error(raw_workspace: str) -> Dict[str, Any]:
    validation = validate_workspace(raw_workspace)
    if not validation.ok or not validation.path:
        return {"ok": False, "error": validation.error or "Некорректный workspace"}
    return {"ok": True, "workspace": validation.path}


def list_workspace_entries(
    *,
    workspace: str,
    path: Optional[str] = None,
) -> Dict[str, Any]:
    ws = Path(workspace).resolve(strict=False)
    try:
        target = resolve_under_workspace(ws, path or ".", must_exist=True)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}

    if not target.is_dir():
        return {"ok": False, "error": f"Не директория: {_rel_posix(ws, target)}"}

    skip = skip_dir_names()
    entries: List[Dict[str, Any]] = []
    try:
        children = sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
    except OSError as exc:
        return {"ok": False, "error": str(exc)}

    truncated = False
    for child in children:
        if child.name in skip:
            continue
        try:
            is_dir = child.is_dir()
            size = None if is_dir else int(child.stat().st_size)
        except OSError:
            continue
        entries.append(
            {
                "name": child.name,
                "path": _rel_posix(ws, child),
                "type": "dir" if is_dir else "file",
                "size": size,
            }
        )
        if len(entries) >= MAX_LIST_ENTRIES:
            truncated = True
            break

    return {
        "ok": True,
        "workspace": str(ws),
        "path": _rel_posix(ws, target),
        "entries": entries,
        "truncated": truncated,
    }


def read_workspace_file(
    *,
    workspace: str,
    path: str,
    offset: int = 1,
    limit: Optional[int] = None,
) -> Dict[str, Any]:
    ws = Path(workspace).resolve(strict=False)
    try:
        target = resolve_under_workspace(ws, path, must_exist=True)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}

    if not target.is_file():
        return {"ok": False, "error": f"Не файл: {_rel_posix(ws, target)}"}

    if _is_probably_binary(target):
        try:
            size = int(target.stat().st_size)
        except OSError:
            size = None
        return {
            "ok": False,
            "error": "Бинарный файл — превью недоступно",
            "binary": True,
            "path": _rel_posix(ws, target),
            "size": size,
        }

    try:
        text = target.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return {"ok": False, "error": str(exc)}

    lines = text.splitlines()
    start_line = max(1, int(offset or 1))
    start = start_line - 1
    if limit is None:
        end = len(lines)
    else:
        end = min(len(lines), start + max(0, int(limit)))
    sliced = lines[start:end]
    content = "\n".join(sliced)
    truncated = False
    if len(content) > MAX_READ_CHARS:
        content = content[:MAX_READ_CHARS]
        truncated = True

    return {
        "ok": True,
        "workspace": str(ws),
        "path": _rel_posix(ws, target),
        "content": content,
        "offset": start_line,
        "line_count": len(lines),
        "returned_lines": len(sliced),
        "truncated": truncated or end < len(lines),
        "size": len(text.encode("utf-8", errors="replace")),
    }


def write_workspace_file(
    *,
    workspace: str,
    path: str,
    content: str,
) -> Dict[str, Any]:
    ws = Path(workspace).resolve(strict=False)
    try:
        target = resolve_under_workspace(ws, path, must_exist=False)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}

    try:
        existed = target.exists()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(str(content), encoding="utf-8")
    except OSError as exc:
        return {"ok": False, "error": str(exc)}

    return {
        "ok": True,
        "workspace": str(ws),
        "path": _rel_posix(ws, target),
        "bytes_written": len(str(content).encode("utf-8")),
        "created": not existed,
    }


def delete_workspace_file(
    *,
    workspace: str,
    path: str,
) -> Dict[str, Any]:
    ws = Path(workspace).resolve(strict=False)
    try:
        target = resolve_under_workspace(ws, path, must_exist=True)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}

    if target.is_dir():
        return {"ok": False, "error": "Удаление директорий через API запрещено"}

    rel = _rel_posix(ws, target)
    try:
        target.unlink()
    except OSError as exc:
        return {"ok": False, "error": str(exc)}

    return {"ok": True, "workspace": str(ws), "path": rel, "deleted": True}
