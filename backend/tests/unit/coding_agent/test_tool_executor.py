"""Тесты tool_executor: параллельные read-only, последовательные записи, dedupe."""

from __future__ import annotations

import asyncio
from pathlib import Path

from backend.coding_agent.tool_executor import ToolRoundState, execute_tool_round
from backend.llm_providers.base import ToolCall


def _run(coro):
    return asyncio.run(coro)


def _tc(name: str, args: dict, call_id: str | None = None) -> ToolCall:
    return ToolCall(id=call_id or f"id-{name}", name=name, arguments=args)


def _state(workspace: str, **kwargs) -> ToolRoundState:
    base = dict(
        workspace=workspace,
        plan_mode=False,
        review_mode=True,
        wants_write=True,
        wants_delete=False,
        multi_file_project=True,
        chat_id="c1",
        bash_broker=None,
        mcp_names=set(),
        overlay={},
    )
    base.update(kwargs)
    return ToolRoundState(**base)


def test_duplicate_write_skipped(tmp_path: Path):
    state = _state(str(tmp_path))
    first = _run(
        execute_tool_round(
            [_tc("write_file", {"path": "a.py", "content": "print(1)\n"}, "w1")],
            state=state,
            max_tool_calls=10,
        )
    )
    assert state.write_tools_executed == 1
    assert "a.py" in state.written_paths
    assert first.round_duplicate_write is False

    second = _run(
        execute_tool_round(
            [_tc("write_file", {"path": "a.py", "content": "print(2)\n"}, "w2")],
            state=state,
            max_tool_calls=10,
        )
    )
    assert second.round_duplicate_write is True
    assert state.duplicate_write_hits >= 1
    # content stayed first write (staged overlay)
    assert state.write_tools_executed == 1
    assert "print(2)" not in (second.tool_messages[0].get("content") or "")


def test_sequential_writes_two_paths(tmp_path: Path):
    state = _state(str(tmp_path))
    result = _run(
        execute_tool_round(
            [
                _tc("write_file", {"path": "a.py", "content": "A\n"}, "w1"),
                _tc("write_file", {"path": "b.py", "content": "B\n"}, "w2"),
            ],
            state=state,
            max_tool_calls=10,
        )
    )
    assert result.round_duplicate_write is False
    assert state.write_tools_executed == 2
    assert state.written_paths == {"a.py", "b.py"}


def test_parallel_readonly_round(tmp_path: Path):
    (tmp_path / "x.txt").write_text("hello", encoding="utf-8")
    state = _state(str(tmp_path), wants_write=False, multi_file_project=False)
    order: list[str] = []

    async def _track():
        # wrap by checking tool messages order after parallel batch
        return await execute_tool_round(
            [
                _tc("ls", {"path": "."}, "r1"),
                _tc("read_file", {"path": "x.txt"}, "r2"),
                _tc("glob", {"pattern": "*.txt"}, "r3"),
            ],
            state=state,
            max_tool_calls=10,
        )

    result = _run(_track())
    assert len(result.tool_messages) == 3
    assert result.round_only_orient is True
    assert state.tool_calls_executed == 3
    assert all(m["role"] == "tool" for m in result.tool_messages)


def test_plan_mode_blocks_write(tmp_path: Path):
    state = _state(str(tmp_path), plan_mode=True, review_mode=False, wants_write=False)
    result = _run(
        execute_tool_round(
            [_tc("write_file", {"path": "nope.py", "content": "x"}, "w1")],
            state=state,
            max_tool_calls=10,
        )
    )
    assert state.write_tools_executed == 0
    content = result.tool_messages[0]["content"]
    assert "ERROR" in content or "plan" in content.lower() or "read-only" in content.lower() or not (tmp_path / "nope.py").exists()
    assert not (tmp_path / "nope.py").exists()


def test_cancel_mid_round(tmp_path: Path):
    cancel = asyncio.Event()
    cancel.set()
    state = _state(str(tmp_path), cancel_event=cancel)
    result = _run(
        execute_tool_round(
            [_tc("write_file", {"path": "a.py", "content": "A"}, "w1")],
            state=state,
            max_tool_calls=10,
        )
    )
    assert result.cancelled is True
    assert state.write_tools_executed == 0
