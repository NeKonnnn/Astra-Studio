"""In-process delegate_task (depth 1)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from backend.coding_agent.delegate import run_delegate_task
from backend.coding_agent.loop import CodingLoopResult
from backend.coding_agent.tool_executor import ToolRoundState, execute_tool_round
from backend.llm_providers.base import ToolCall


def _run(coro):
    return asyncio.run(coro)


def test_delegate_rejects_plan_mode(tmp_path: Path):
    raw = _run(
        run_delegate_task(
            prompt="make a.py",
            workspace=str(tmp_path),
            model_path="m",
            plan_mode=True,
            review_mode=False,
            overlay={},
            chat_id="c",
            require_bash_approval=False,
            temperature=0.2,
            max_tokens=512,
            request_extra={},
            event_callback=None,
            delegate_depth=0,
        )
    )
    assert raw["ok"] is False
    assert "plan" in (raw.get("error") or "").lower()


def test_delegate_rejects_nested_depth(tmp_path: Path):
    raw = _run(
        run_delegate_task(
            prompt="make a.py",
            workspace=str(tmp_path),
            model_path="m",
            plan_mode=False,
            review_mode=True,
            overlay={},
            chat_id="c",
            require_bash_approval=False,
            temperature=0.2,
            max_tokens=512,
            request_extra={},
            event_callback=None,
            delegate_depth=1,
        )
    )
    assert raw["ok"] is False
    assert "nested" in (raw.get("error") or "").lower()


def test_delegate_runs_nested_loop(tmp_path: Path):
    fake_result = CodingLoopResult(
        content="Wrote util.py",
        tool_calls_executed=1,
        iterations=1,
        mode="coding_write_ok",
        workspace=str(tmp_path),
    )

    async def _fake_run(**kwargs):
        assert kwargs.get("delegate_depth") == 1
        assert kwargs.get("overlay") is not None
        return fake_result

    with patch("backend.coding_agent.loop.CodingAgentLoop.run", new=AsyncMock(side_effect=_fake_run)):
        raw = _run(
            run_delegate_task(
                prompt="create util.py with hello",
                workspace=str(tmp_path),
                model_path="fake-model",
                plan_mode=False,
                review_mode=True,
                overlay={},
                chat_id="c1",
                require_bash_approval=False,
                temperature=0.2,
                max_tokens=512,
                request_extra={},
                event_callback=None,
                delegate_depth=0,
            )
        )
    assert raw["ok"] is True
    assert "util.py" in (raw.get("output") or "") or "Wrote" in (raw.get("output") or "")


def test_executor_delegate_depth_gate(tmp_path: Path):
    state = ToolRoundState(
        workspace=str(tmp_path),
        plan_mode=False,
        review_mode=True,
        wants_write=True,
        wants_delete=False,
        multi_file_project=True,
        chat_id="c",
        bash_broker=None,
        mcp_names=set(),
        overlay={},
        model_path="m",
        delegate_depth=1,
    )
    result = _run(
        execute_tool_round(
            [ToolCall(id="d1", name="delegate_task", arguments={"prompt": "x"})],
            state=state,
            max_tool_calls=5,
        )
    )
    assert len(result.tool_messages) == 1
    assert "nested" in (result.tool_messages[0]["content"] or "").lower()
