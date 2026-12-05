"""HITL broker for coding-agent bash commands (Review mode)."""

from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, Literal, Optional, Set

Decision = Literal["allow_once", "allow_session", "allow_always", "deny"]
EmitFn = Callable[[Dict[str, Any]], Awaitable[None]]


@dataclass
class _Pending:
    future: asyncio.Future
    command: str
    workspace: str
    chat_id: Optional[str]
    created_at: float = field(default_factory=time.time)


class BashApprovalBroker:
    def __init__(self) -> None:
        self._pending: Dict[str, _Pending] = {}
        self._session_allow: Dict[str, Set[str]] = {}
        self._always_allow: Set[str] = set()
        self._lock = asyncio.Lock()

    @staticmethod
    def normalize_command(command: str) -> str:
        return " ".join(str(command or "").strip().split())

    def is_preapproved(self, *, command: str, chat_id: Optional[str]) -> bool:
        key = self.normalize_command(command)
        if not key:
            return False
        if key in self._always_allow or "*" in self._always_allow:
            return True
        if chat_id:
            allowed = self._session_allow.get(str(chat_id)) or set()
            if key in allowed or "*" in allowed:
                return True
        return False

    def remember(self, *, command: str, chat_id: Optional[str], scope: Decision) -> None:
        key = self.normalize_command(command)
        if not key:
            return
        if scope == "allow_always":
            self._always_allow.add(key)
            return
        if scope == "allow_session" and chat_id:
            self._session_allow.setdefault(str(chat_id), set()).add(key)

    async def request(
        self,
        *,
        command: str,
        workspace: str,
        chat_id: Optional[str],
        emit: Optional[EmitFn],
        timeout_sec: float = 300.0,
    ) -> Decision:
        key = self.normalize_command(command)
        if self.is_preapproved(command=key, chat_id=chat_id):
            return "allow_once"

        approval_id = str(uuid.uuid4())
        loop = asyncio.get_running_loop()
        fut: asyncio.Future = loop.create_future()
        async with self._lock:
            self._pending[approval_id] = _Pending(
                future=fut,
                command=key,
                workspace=workspace,
                chat_id=str(chat_id) if chat_id else None,
            )

        if emit:
            await emit(
                {
                    "type": "bash_approval",
                    "approval_id": approval_id,
                    "command": key,
                    "workspace": workspace,
                    "chat_id": chat_id,
                    "timestamp": time.time(),
                }
            )

        try:
            decision = await asyncio.wait_for(fut, timeout=max(5.0, float(timeout_sec)))
        except asyncio.TimeoutError:
            decision = "deny"
            if emit:
                await emit(
                    {
                        "type": "bash_approval_timeout",
                        "approval_id": approval_id,
                        "command": key,
                        "timestamp": time.time(),
                    }
                )
        finally:
            async with self._lock:
                self._pending.pop(approval_id, None)

        if decision not in ("allow_once", "allow_session", "allow_always", "deny"):
            return "deny"
        if decision in ("allow_session", "allow_always"):
            self.remember(command=key, chat_id=chat_id, scope=decision)
        return decision  # type: ignore[return-value]

    def resolve(
        self,
        approval_id: str,
        decision: str,
        *,
        chat_id: Optional[str] = None,
    ) -> bool:
        pending = self._pending.get(str(approval_id or "").strip())
        if not pending:
            return False
        if chat_id and pending.chat_id and str(chat_id) != pending.chat_id:
            return False
        if pending.future.done():
            return False
        norm = str(decision or "").strip().lower()
        if norm in ("allow", "allow_once", "once"):
            norm = "allow_once"
        elif norm in ("session", "allow_session"):
            norm = "allow_session"
        elif norm in ("always", "allow_always"):
            norm = "allow_always"
        elif norm in ("deny", "reject", "no"):
            norm = "deny"
        else:
            return False
        pending.future.set_result(norm)
        return True

    def cancel_chat(self, chat_id: Optional[str]) -> int:
        if not chat_id:
            return 0
        cid = str(chat_id)
        cancelled = 0
        for approval_id, pending in list(self._pending.items()):
            if pending.chat_id == cid and not pending.future.done():
                pending.future.set_result("deny")
                cancelled += 1
        return cancelled


_broker: Optional[BashApprovalBroker] = None


def get_bash_approval_broker() -> BashApprovalBroker:
    global _broker
    if _broker is None:
        _broker = BashApprovalBroker()
    return _broker
