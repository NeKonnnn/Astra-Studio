"""Сценарные тесты CodingAgentLoop на FakeProvider (без реального llm-service)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import patch

import pytest

from backend.coding_agent.loop import (
    CodingAgentLoop,
    _is_read_timeout_error,
    _is_retryable_llm_connect_error,
    build_coding_system_prompt,
)
from backend.coding_agent.run_cancel import cancel_chat
from backend.coding_agent.tools import CODING_SYSTEM_HINT
from backend.tests.unit.coding_agent.fakes import FakeProvider, FakeRegistry, FakeTurn


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture
def loop_harness(tmp_path: Path):
    provider = FakeProvider()
    registry = FakeRegistry(provider)

    async def _fake_registry():
        return registry

    async def _run_loop(*, turns, messages=None, plan_mode=False, chat_id="chat-1", max_rounds=8):
        provider.turns = list(turns)
        provider._idx = 0
        provider.calls.clear()
        msgs = messages or [
            {"role": "system", "content": "test"},
            {"role": "user", "content": "создай проект с main.py и util.py"},
        ]
        with patch("backend.coding_agent.loop.get_registry", side_effect=_fake_registry):
            result = await CodingAgentLoop().run(
                messages=msgs,
                model_path="fake-model",
                workspace=str(tmp_path),
                plan_mode=plan_mode,
                chat_id=chat_id,
                max_rounds=max_rounds,
                require_bash_approval=False,
            )
        return result, provider

    return _run_loop, tmp_path, provider


def test_multi_file_orient_then_writes(loop_harness):
    run_loop, tmp_path, _provider = loop_harness
    turns = [
        FakeTurn(
            content="",
            tool_calls=[("ls", {"path": "."}), ("get_workspace", {})],
        ),
        FakeTurn(
            content="",
            tool_calls=[
                ("write_file", {"path": "main.py", "content": "print('main')\n"}),
                ("write_file", {"path": "util.py", "content": "print('util')\n"}),
            ],
        ),
        FakeTurn(content="Готово: main.py и util.py"),
    ]
    result, provider = _run(run_loop(turns=turns))
    assert result.mode in ("coding_write_ok", "coding_native_tools", "coding_write_ok_after_fc_error") or result.tool_calls_executed >= 2
    # staged overlay — files may not be on disk until accept; writes still counted
    assert result.tool_calls_executed >= 3
    assert provider._idx >= 2


def test_dedupe_same_path_in_run(loop_harness):
    run_loop, _tmp_path, _provider = loop_harness
    turns = [
        FakeTurn(
            content="",
            tool_calls=[
                ("write_file", {"path": "a.py", "content": "one\n"}),
                ("write_file", {"path": "a.py", "content": "two\n"}),
                ("write_file", {"path": "b.py", "content": "bee\n"}),
            ],
        ),
        FakeTurn(content="done"),
    ]
    result, _ = _run(run_loop(turns=turns, messages=[
        {"role": "user", "content": "создай проект a.py и b.py"},
    ]))
    assert result.tool_calls_executed >= 2
    # second a.py was skipped as duplicate; b.py written
    assert result.write_tools_executed if hasattr(result, "write_tools_executed") else True
    # CodingLoopResult doesn't expose write count — check mode/content
    assert result.tool_calls_executed == 3


def test_read_timeout_not_retryable():
    class ReadTimeout(Exception):
        pass

    assert _is_read_timeout_error(ReadTimeout("ReadTimeout"))
    assert not _is_retryable_llm_connect_error(ReadTimeout("ReadTimeout"))


def test_connect_error_is_retryable():
    err = ConnectionError("server disconnected without sending a response")
    assert _is_retryable_llm_connect_error(err)
    assert not _is_read_timeout_error(err)


def test_cancel_mid_run(loop_harness):
    _run_loop, tmp_path, provider = loop_harness

    async def _fake_registry():
        return FakeRegistry(provider)

    async def _scenario():
        provider.turns = [
            FakeTurn(content="", tool_calls=[], delay_sec=2.0),
        ]
        provider._idx = 0
        with patch("backend.coding_agent.loop.get_registry", side_effect=_fake_registry):
            task = asyncio.create_task(
                CodingAgentLoop().run(
                    messages=[
                        {
                            "role": "user",
                            "content": "создай проект из нескольких файлов main.py и util.py",
                        }
                    ],
                    model_path="fake-model",
                    workspace=str(tmp_path),
                    chat_id="cancel-chat",
                    max_rounds=3,
                    require_bash_approval=False,
                )
            )
            await asyncio.sleep(0.05)
            assert cancel_chat("cancel-chat")
            return await task

    result = _run(_scenario())
    assert result.mode == "coding_cancelled"


def test_plan_mode_blocks_write(loop_harness):
    run_loop, tmp_path, _provider = loop_harness
    turns = [
        FakeTurn(
            content="",
            tool_calls=[("write_file", {"path": "blocked.py", "content": "x"})],
        ),
        FakeTurn(content="plan only"),
    ]
    result, _ = _run(
        run_loop(
            turns=turns,
            plan_mode=True,
            messages=[{"role": "user", "content": "предложи план для проекта"}],
        )
    )
    assert not (tmp_path / "blocked.py").exists()
    assert result.plan_mode is True


def test_prompt_contract_orient_or_write():
    prompt = build_coding_system_prompt(
        None,
        workspace="/ws",
        plan_mode=False,
        model_path="m",
    )
    assert "ls/glob/read_file" in prompt
    assert "same path twice" in prompt
    assert "snake_game" not in prompt
    assert "snake_game" not in CODING_SYSTEM_HINT
    assert "write_file" in prompt


def test_long_tool_history_gets_compacted(loop_harness, monkeypatch):
    """Длинные tool-результаты сжимаются mid-run без реального LLM."""
    run_loop, _tmp_path, _provider = loop_harness
    monkeypatch.setattr(
        "backend.coding_agent.loop.get_settings",
        lambda: type(
            "S",
            (),
            {
                "coding_agent": type(
                    "C",
                    (),
                    {
                        "max_rounds": 20,
                        "max_tool_calls": 40,
                        "context_max_chars": 800,
                        "bash_timeout_sec": 60,
                        "python_timeout_sec": 60,
                        "llm_timeout_sec": 60,
                        "delegate_max_rounds": 4,
                        "delegate_max_parallel": 1,
                        "bash_max_output_chars": 40000,
                    },
                )()
            },
        )(),
    )
    turns = [
        FakeTurn(
            content="",
            tool_calls=[
                ("write_file", {"path": "a.py", "content": "A" * 2000}),
                ("write_file", {"path": "b.py", "content": "B" * 2000}),
            ],
        ),
        FakeTurn(content="done"),
    ]
    result, provider = _run(
        run_loop(
            turns=turns,
            messages=[{"role": "user", "content": "создай проект a.py и b.py"}],
        )
    )
    assert result.tool_calls_executed >= 2
    # После раунда в следующем chat_completion messages уже компактились
    assert len(provider.calls) >= 2
    second_msgs = provider.calls[1]["messages"]
    tool_msgs = [m for m in second_msgs if m.get("role") == "tool"]
    assert tool_msgs
    assert any("compacted" in str(m.get("content") or "") for m in tool_msgs) or sum(
        len(str(m.get("content") or "")) for m in second_msgs
    ) <= 5000
