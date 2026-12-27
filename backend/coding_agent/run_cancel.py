"""Токены отмены для активного coding-run по chat_id."""

from __future__ import annotations

import asyncio
from typing import Dict, Optional

_lock = asyncio.Lock()
_by_chat: Dict[str, asyncio.Event] = {}


def _key(chat_id: Optional[str]) -> Optional[str]:
    cid = str(chat_id or "").strip()
    return cid or None


async def begin_run(chat_id: Optional[str]) -> asyncio.Event:
    """Зарегистрировать (или заменить) cancel-event для чата; вернуть event этого run."""
    key = _key(chat_id)
    ev = asyncio.Event()
    if not key:
        return ev
    async with _lock:
        _by_chat[key] = ev
    return ev


async def end_run(chat_id: Optional[str], event: Optional[asyncio.Event] = None) -> None:
    """Снять регистрацию run после завершения."""
    key = _key(chat_id)
    if not key:
        return
    async with _lock:
        cur = _by_chat.get(key)
        if event is None or cur is event:
            _by_chat.pop(key, None)


def cancel_chat(chat_id: Optional[str]) -> bool:
    """Сигнал отмены для чата (sync; безопасно из socket-хендлеров)."""
    key = _key(chat_id)
    if not key:
        return False
    ev = _by_chat.get(key)
    if ev is None:
        return False
    ev.set()
    return True


def is_cancelled(event: Optional[asyncio.Event]) -> bool:
    """Проверить, выставлен ли cancel для данного event."""
    return bool(event is not None and event.is_set())
