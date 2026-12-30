"""Голосовой ask вызывает MCP, если у чата включены tool_ids."""

import json

import pytest

from backend.mcp.types import AgentLoopResult
from backend.voice_assistant.live import iter_ask_sse

pytestmark = pytest.mark.unit


def _events(chunks):
    out = []
    for raw in chunks:
        line = next((part[5:].strip() for part in raw.splitlines() if part.startswith("data:")), "")
        if line:
            out.append(json.loads(line))
    return out


@pytest.mark.asyncio
async def test_ask_stream_runs_mcp_when_tools_enabled(monkeypatch):
    captured = {}

    async def fake_mcp(**kwargs):
        captured.update(kwargs)
        cb = kwargs.get("stream_callback")
        if cb:
            cb("Тикет создан.", "Тикет создан.", "content")
        return AgentLoopResult(content="Тикет создан.", content_streamed=True, tool_calls_executed=1)

    monkeypatch.setattr("backend.mcp.chat_integration.run_mcp_for_chat", fake_mcp)
    monkeypatch.setattr("backend.auth.agent_platform_roles.user_can_use_mcp", lambda user: True)

    def fake_ask(*_a, **_k):
        raise AssertionError("plain ask should not run when MCP answered")

    chunks = [
        chunk
        async for chunk in iter_ask_sse(
            "создай тикет",
            ask_agent=fake_ask,
            model_path="llm-svc://local/model",
            tool_ids=["server:mcp:jira"],
            user={"user_id": "admin", "username": "admin", "is_admin": True},
            chat_id="chat-1",
        )
    ]
    events = _events(chunks)
    assert captured["tool_ids"] == ["server:mcp:jira"]
    assert captured["chat_id"] == "chat-1"
    assert captured["user_message"] == "создай тикет"
    assert any(evt.get("type") == "token" and "Тикет создан" in (evt.get("text") or "") for evt in events)
    assert events[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_ask_stream_emits_mcp_content_when_stream_flag_lies(monkeypatch):
    async def fake_mcp(**_kwargs):
        return AgentLoopResult(
            content="В Москве около нуля.",
            content_streamed=True,
            tool_calls_executed=1,
        )

    monkeypatch.setattr("backend.mcp.chat_integration.run_mcp_for_chat", fake_mcp)
    monkeypatch.setattr("backend.auth.agent_platform_roles.user_can_use_mcp", lambda user: True)

    def fake_ask(*_a, **_k):
        raise AssertionError("plain ask should not run when MCP returned content")

    chunks = [
        chunk
        async for chunk in iter_ask_sse(
            "какая погода в москве",
            ask_agent=fake_ask,
            model_path="llm-svc://local/model",
            tool_ids=["server:mcp:websearch"],
            user={"user_id": "admin", "username": "admin", "is_admin": True},
            chat_id="chat-1",
        )
    ]
    events = _events(chunks)
    assert any(evt.get("type") == "token" and "около нуля" in (evt.get("text") or "") for evt in events)
    assert events[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_ask_stream_speaks_short_error_on_llm_outage(monkeypatch):
    from backend.llm_providers.routing import LLM_USER_FACING_OUTAGE_TEXT
    from backend.voice_assistant.live import VOICE_MCP_OUTAGE_SPEAK

    async def fake_mcp(**_kwargs):
        return AgentLoopResult(
            content=LLM_USER_FACING_OUTAGE_TEXT,
            content_streamed=True,
            tool_calls_executed=1,
        )

    monkeypatch.setattr("backend.mcp.chat_integration.run_mcp_for_chat", fake_mcp)
    monkeypatch.setattr("backend.auth.agent_platform_roles.user_can_use_mcp", lambda user: True)

    def fake_ask(*_a, **_k):
        raise AssertionError("plain ask should not run when MCP returned outage text")

    chunks = [
        chunk
        async for chunk in iter_ask_sse(
            "какая погода в москве",
            ask_agent=fake_ask,
            model_path="llm-svc://local/model",
            tool_ids=["server:mcp:websearch"],
            user={"user_id": "admin", "username": "admin", "is_admin": True},
            chat_id="chat-1",
        )
    ]
    events = _events(chunks)
    spoken = " ".join(evt.get("text") or "" for evt in events if evt.get("type") == "token")
    assert VOICE_MCP_OUTAGE_SPEAK in spoken
    assert "связь с моделью упала" not in spoken
    assert events[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_ask_stream_does_not_plain_fallback_when_mcp_crashes(monkeypatch):
    from backend.voice_assistant.live import VOICE_MCP_OUTAGE_SPEAK

    async def fake_mcp(**_kwargs):
        raise RuntimeError("System message must be at the beginning.")

    monkeypatch.setattr("backend.mcp.chat_integration.run_mcp_for_chat", fake_mcp)
    monkeypatch.setattr("backend.auth.agent_platform_roles.user_can_use_mcp", lambda user: True)

    def fake_ask(*_a, **_k):
        raise AssertionError("plain ask must not replace a failed MCP answer")

    chunks = [
        chunk
        async for chunk in iter_ask_sse(
            "какая погода в москве",
            ask_agent=fake_ask,
            model_path="llm-svc://local/model",
            tool_ids=["server:mcp:websearch"],
            user={"user_id": "admin", "username": "admin", "is_admin": True},
            chat_id="chat-1",
        )
    ]
    events = _events(chunks)
    spoken = " ".join(evt.get("text") or "" for evt in events if evt.get("type") == "token")
    assert VOICE_MCP_OUTAGE_SPEAK in spoken
    assert events[-1]["type"] == "done"


@pytest.mark.asyncio
async def test_ask_stream_falls_back_when_mcp_has_no_tools(monkeypatch):
    async def fake_mcp(**_kwargs):
        return None

    monkeypatch.setattr("backend.mcp.chat_integration.run_mcp_for_chat", fake_mcp)
    monkeypatch.setattr("backend.auth.agent_platform_roles.user_can_use_mcp", lambda user: True)

    def fake_ask(text, **kwargs):
        cb = kwargs.get("stream_callback")
        if cb:
            cb("Обычный ответ.", "Обычный ответ.", "content")
        return "Обычный ответ."

    chunks = [
        chunk
        async for chunk in iter_ask_sse(
            "какая погода",
            ask_agent=fake_ask,
            model_path="llm-svc://local/model",
            tool_ids=["server:mcp:jira"],
            user={"user_id": "admin", "username": "admin", "is_admin": True},
            chat_id="chat-1",
        )
    ]
    events = _events(chunks)
    assert any(evt.get("type") == "token" and "Обычный ответ" in (evt.get("text") or "") for evt in events)
    assert events[-1]["type"] == "done"
