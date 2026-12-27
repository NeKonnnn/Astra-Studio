"""Интенты, классы tools и nudge-подсказки после раунда coding-агента."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Set

WRITE_TOOLS = frozenset({"write_file", "edit_file", "apply_patch"})
DELETE_TOOLS = frozenset({"delete_file"})
# Ориентация / планирование без записи файлов.
ORIENT_TOOLS = frozenset(
    {"get_workspace", "ls", "glob", "grep", "read_file", "todowrite", "update_plan"}
)
# Read-only tools — можно выполнять параллельно в одном раунде.
READONLY_TOOLS = frozenset({"get_workspace", "ls", "glob", "grep", "read_file"})
MUTATING_TOOLS = WRITE_TOOLS | DELETE_TOOLS | frozenset({"bash", "python", "delegate_task"})

NUDGE_PREFIX = "[Coding agent]"

_DELETE_INTENT_RE = re.compile(
    r"(удали|удалить|delete|remove|unlink|стер|убери)\s+(?:файл\s+)?",
    re.IGNORECASE,
)
_EDIT_INTENT_RE = re.compile(
    r"(измени|изменить|поменяй|поменять|замени|заменить|replace|update|edit|перепиши|переписать)",
    re.IGNORECASE,
)
_WRITE_INTENT_RE = re.compile(
    r"(созда[йеёт]|создай|создать|сохрани|запиши|напиш|написать|write|save|create|build|"
    r"сдела[йеём]|проект|файлик|разбивк|сгенер|игру|игра\b|"
    r"реализ|implement|начинай|по\s+план|пиши\s+код|код\s+в\s+файл|в\s+файлах|"
    r"сделай сайт|сделай лендинг|создай файл|index\.html|\.py\b|\.html\b|\.js\b|\.ts\b)",
    re.IGNORECASE,
)
_MULTI_FILE_INTENT_RE = re.compile(
    r"(проект|разбивк|файлик|нескольк|модул|пакет|package|структур|по\s+файлам|"
    r"multi[- ]?file|игр[ауеы]|app/|src/|компонент|main\.py|game\.py)",
    re.IGNORECASE,
)
MKDIR_BASH_RE = re.compile(r"\bmkdir\b", re.IGNORECASE)
FILE_MUTATION_CLAIM_RE = re.compile(
    r"(?:файл[аы]?\s+(?:измен[её]н|записан|создан|удал[её]н|обновл[её]н)|"
    r"создал[аи]?\s+(?:файл|проект|структур)|"
    r"проект\s+(?:готов|создан)|"
    r"файл[ыа]?\s+создан|"
    r"file\s+(?:has been )?(?:changed|updated|saved|created|deleted|written))",
    re.IGNORECASE,
)


def user_corpus(messages: List[Dict[str, Any]], *, max_msgs: int = 10) -> str:
    """Последние user-реплики (без служебных nudge)."""
    chunks: List[str] = []
    for msg in messages:
        if msg.get("role") != "user":
            continue
        c = str(msg.get("content") or "").strip()
        if not c or c.startswith(NUDGE_PREFIX):
            continue
        chunks.append(c)
    return "\n".join(chunks[-max_msgs:])


def last_user_message(messages: List[Dict[str, Any]]) -> str:
    for msg in reversed(messages):
        if str(msg.get("role") or "") == "user":
            return str(msg.get("content") or "")
    return ""


def wants_multi_file_project(text: str) -> bool:
    return bool(_MULTI_FILE_INTENT_RE.search(text or ""))


def wants_delete(messages: List[Dict[str, Any]], *, plan_mode: bool) -> bool:
    if plan_mode:
        return False
    return bool(_DELETE_INTENT_RE.search(last_user_message(messages)))


def message_wants_coding_agent(text: str, *, plan_mode: bool = False) -> bool:
    if plan_mode:
        return False
    t = (text or "").strip()
    if not t:
        return False
    if _DELETE_INTENT_RE.search(t):
        return True
    if _EDIT_INTENT_RE.search(t):
        return True
    return bool(_WRITE_INTENT_RE.search(t))


def wants_edit(messages: List[Dict[str, Any]], *, plan_mode: bool) -> bool:
    if plan_mode:
        return False
    text = last_user_message(messages)
    if wants_delete(messages, plan_mode=False):
        return False
    return bool(_EDIT_INTENT_RE.search(text))


def wants_write(messages: List[Dict[str, Any]], *, plan_mode: bool) -> bool:
    if plan_mode:
        return False
    if wants_delete(messages, plan_mode=False):
        return False
    text = user_corpus(messages) or last_user_message(messages)
    return bool(_WRITE_INTENT_RE.search(text))


def mutation_note_from_raw(tool_name: str, raw: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not raw or not raw.get("ok"):
        return None
    paths: List[str] = []
    if isinstance(raw.get("paths"), list):
        paths = [str(p) for p in raw["paths"] if p]
    elif raw.get("path"):
        paths = [str(raw["path"])]
    elif isinstance(raw.get("staged_files"), list):
        paths = [
            str(item.get("path"))
            for item in raw["staged_files"]
            if isinstance(item, dict) and item.get("path")
        ]
    if not paths and tool_name not in WRITE_TOOLS and tool_name not in DELETE_TOOLS:
        return None
    return {
        "tool": tool_name,
        "paths": paths,
        "action": raw.get("action") or tool_name,
        "created": bool(raw.get("created")),
        "changed": bool(raw.get("changed")) if "changed" in raw else True,
        "staged": bool(raw.get("staged")),
        "lines_added": raw.get("lines_added"),
        "lines_removed": raw.get("lines_removed"),
    }


def append_nudge(messages: List[Dict[str, Any]], text: str) -> None:
    """Добавить nudge с гигиеной: не два user подряд после tool-цепочки без смысла."""
    body = text.strip()
    if not body.startswith(NUDGE_PREFIX):
        body = f"{NUDGE_PREFIX} {body}"
    # Если последний уже такой же nudge — не дублируем.
    if messages:
        last = messages[-1]
        if last.get("role") == "user" and str(last.get("content") or "").strip() == body:
            return
    messages.append({"role": "user", "content": body})


def mkdir_nudge() -> str:
    return (
        f"{NUDGE_PREFIX} Folder step is done. Do NOT call mkdir again. "
        "Your next tools MUST be write_file calls with FULL code for each "
        "planned file (paths under the project folder)."
    )


def orient_nudge() -> str:
    return (
        f"{NUDGE_PREFIX} Stop exploring. Workspace is already known. "
        "Do NOT call get_workspace/ls/todowrite again unless you must read "
        "an existing file. Your next tools MUST be write_file with FULL code "
        "for each planned source file (parents are created automatically)."
    )


def duplicate_write_nudge(written_paths: Set[str]) -> str:
    already = ", ".join(sorted(written_paths)[:12]) or "(none)"
    return (
        f"{NUDGE_PREFIX} Do not rewrite files you already created. "
        f"Already written this run: {already}. "
        "Next tools MUST be write_file for NEW paths only, with FULL code "
        "(folder/file names from the user request)."
    )


def multi_file_continue_nudge(write_tools_executed: int) -> str:
    return (
        f"{NUDGE_PREFIX} User asked for a multi-file project. "
        f"Only {write_tools_executed} write_file/edit so far — that is not enough. "
        "Do NOT only describe the folder tree in chat. "
        "Do NOT call mkdir again if the folder already exists. "
        "Continue NOW: call write_file for EACH source file with FULL code "
        "(paths under the project folder from the user request). "
        "When every file is written, stop tools and list the created paths."
    )
