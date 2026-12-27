"""Сжатие истории сообщений coding-loop (старые tool-результаты)."""

from __future__ import annotations

from typing import Any, Dict, List, Tuple


def _msg_chars(msg: Dict[str, Any]) -> int:
    return len(str(msg.get("content") or ""))


def total_message_chars(messages: List[Dict[str, Any]]) -> int:
    return sum(_msg_chars(m) for m in messages)


def compact_tool_history(
    messages: List[Dict[str, Any]],
    *,
    max_chars: int,
    keep_recent_tools: int = 6,
) -> Tuple[List[Dict[str, Any]], bool]:
    """
    Если суммарный размер > max_chars — ужать старые role=tool до коротких заглушек.
    System / последние user / последние keep_recent_tools tool не трогаем агрессивно.
    """
    if max_chars <= 0 or total_message_chars(messages) <= max_chars:
        return messages, False

    tool_idxs = [i for i, m in enumerate(messages) if m.get("role") == "tool"]
    if not tool_idxs:
        return messages, False

    protect = set(tool_idxs[-keep_recent_tools:])
    out = [dict(m) for m in messages]
    changed = False
    for i in tool_idxs:
        if i in protect:
            continue
        content = str(out[i].get("content") or "")
        if len(content) <= 240:
            continue
        name = str(out[i].get("name") or "tool")
        out[i] = {
            **out[i],
            "content": (
                f"[compacted tool result: {name}; was {len(content)} chars] "
                f"{content[:160]}…"
            ),
        }
        changed = True
        if total_message_chars(out) <= max_chars:
            break

    # Если всё ещё велико — дополнительно ужать protected tool, кроме самого последнего.
    if total_message_chars(out) > max_chars:
        for i in tool_idxs[:-1]:
            content = str(out[i].get("content") or "")
            if len(content) <= 120:
                continue
            name = str(out[i].get("name") or "tool")
            out[i] = {
                **out[i],
                "content": f"[compacted: {name}; {len(content)} chars omitted]",
            }
            changed = True
            if total_message_chars(out) <= max_chars:
                break

    return out, changed
