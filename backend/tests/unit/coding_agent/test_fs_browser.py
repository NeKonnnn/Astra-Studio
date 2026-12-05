"""Unit tests for coding workspace FS browser helpers."""

from __future__ import annotations

from pathlib import Path

from backend.coding_agent.fs_browser import (
    list_workspace_entries,
    read_workspace_file,
    write_workspace_file,
    delete_workspace_file,
)
from backend.coding_agent.tools import execute_coding_tool
import asyncio


def test_list_and_read_roundtrip(tmp_path: Path):
    (tmp_path / "a.txt").write_text("hello\nworld\n", encoding="utf-8")
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "b.py").write_text("print(1)\n", encoding="utf-8")

    listed = list_workspace_entries(workspace=str(tmp_path), path=".")
    assert listed["ok"] is True
    names = {e["name"] for e in listed["entries"]}
    assert "a.txt" in names
    assert "sub" in names

    read = read_workspace_file(workspace=str(tmp_path), path="a.txt")
    assert read["ok"] is True
    assert "hello" in (read.get("content") or "")


def test_write_and_delete(tmp_path: Path):
    wr = write_workspace_file(workspace=str(tmp_path), path="n.txt", content="x")
    assert wr["ok"] is True
    assert (tmp_path / "n.txt").read_text(encoding="utf-8") == "x"
    dl = delete_workspace_file(workspace=str(tmp_path), path="n.txt")
    assert dl["ok"] is True
    assert not (tmp_path / "n.txt").exists()


def test_review_mode_stages_write(tmp_path: Path):
    overlay: dict = {}

    async def _run():
        return await execute_coding_tool(
            "write_file",
            {"path": "staged.txt", "content": "pending"},
            workspace=str(tmp_path),
            review_mode=True,
            overlay=overlay,
        )

    raw = asyncio.run(_run())
    assert raw["ok"] is True
    assert raw.get("staged") is True
    assert overlay.get("staged.txt") == "pending"
    assert not (tmp_path / "staged.txt").exists()


def test_format_tool_result_includes_stderr_on_error():
    from backend.coding_agent.tools import format_tool_result_for_llm

    text = format_tool_result_for_llm(
        {
            "ok": False,
            "error": "exit_code=1",
            "output": "ModuleNotFoundError: No module named 'pygame'",
        }
    )
    assert "exit_code=1" in text
    assert "pygame" in text


def test_build_prompt_always_mentions_staging():
    from backend.coding_agent.loop import build_coding_system_prompt

    prompt = build_coding_system_prompt(
        None,
        workspace="/ws",
        plan_mode=False,
        model_path="local/x",
        review_mode=False,
    )
    assert "Accept/Reject" in prompt
    assert "PLAN" not in prompt.split("Mode:", 1)[-1][:80]


def test_bash_approval_broker_session_and_resolve(tmp_path: Path):
    from backend.coding_agent.bash_approval import BashApprovalBroker

    broker = BashApprovalBroker()

    async def _run():
        emitted = []

        async def emit(payload):
            emitted.append(payload)

        task = asyncio.create_task(
            broker.request(
                command="echo hi",
                workspace=str(tmp_path),
                chat_id="c1",
                emit=emit,
                timeout_sec=2,
            )
        )
        await asyncio.sleep(0.05)
        assert emitted and emitted[0]["type"] == "bash_approval"
        ok = broker.resolve(emitted[0]["approval_id"], "allow_session", chat_id="c1")
        assert ok is True
        decision = await task
        assert decision == "allow_session"
        # second call preapproved for session
        decision2 = await broker.request(
            command="echo hi",
            workspace=str(tmp_path),
            chat_id="c1",
            emit=emit,
            timeout_sec=1,
        )
        assert decision2 == "allow_once"
        assert len(emitted) == 1

    asyncio.run(_run())
