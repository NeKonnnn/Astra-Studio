"""Фейковый LLM-провайдер и хелперы для сценариев coding-loop."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Union

from backend.llm_providers.base import ChatResult, ToolCall


@dataclass
class FakeTurn:
    """Один ответ chat_completion. tool_calls — ToolCall или кортежи (name, args)."""

    content: str = ""
    tool_calls: Sequence[Union[ToolCall, tuple]] = field(default_factory=list)
    delay_sec: float = 0.0
    error: Optional[BaseException] = None


def _normalize_tool_calls(raw: Sequence[Union[ToolCall, tuple]]) -> List[ToolCall]:
    out: List[ToolCall] = []
    for idx, item in enumerate(raw):
        if isinstance(item, ToolCall):
            out.append(item)
            continue
        name, args = item[0], item[1] if len(item) > 1 else {}
        call_id = item[2] if len(item) > 2 else f"fake-{idx}-{name}"
        out.append(ToolCall(id=str(call_id), name=str(name), arguments=dict(args or {})))
    return out


class FakeProvider:
    """Скриптовый провайдер: заранее заданные turns; опционально ошибки connect/read."""

    id = "fake"

    def __init__(self, turns: Optional[List[FakeTurn]] = None) -> None:
        self.turns = list(turns or [])
        self.calls: List[Dict[str, Any]] = []
        self._idx = 0

    def resolve_model(self, model_path: str) -> str:
        return model_path or "fake-model"

    async def list_models(self):
        return [type("M", (), {"model_id": "fake-model"})()]

    async def ensure_model_loaded(self, model_id: str) -> bool:
        return True

    async def chat(self, messages, model_id, **kwargs) -> str:
        result = await self.chat_completion(messages, model_id, **kwargs)
        return result.content or ""

    async def chat_completion(self, messages, model_id, **kwargs) -> ChatResult:
        self.calls.append({"messages": list(messages), "model_id": model_id, **kwargs})
        if self._idx >= len(self.turns):
            return ChatResult(content="(fake: no more turns)")
        turn = self.turns[self._idx]
        self._idx += 1
        if turn.delay_sec:
            await asyncio.sleep(turn.delay_sec)
        if turn.error is not None:
            raise turn.error
        return ChatResult(
            content=turn.content,
            tool_calls=_normalize_tool_calls(turn.tool_calls),
        )


class FakeRegistry:
    def __init__(self, provider: FakeProvider, model_id: str = "fake-model") -> None:
        self.provider = provider
        self.model_id = model_id

    def resolve(self, model_path: str):
        return self.provider, self.model_id or model_path
