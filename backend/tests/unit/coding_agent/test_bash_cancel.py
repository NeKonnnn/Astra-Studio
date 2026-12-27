"""Bash timeout/cancel на локальном workspace."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from backend.coding_agent.tools import execute_coding_tool


def _run(coro):
    return asyncio.run(coro)


def test_bash_timeout(tmp_path: Path):
    if sys.platform == "win32":
        cmd = "ping -n 5 127.0.0.1 >NUL"
    else:
        cmd = "sleep 5"
    raw = _run(
        execute_coding_tool(
            "bash",
            {"command": cmd, "timeout_sec": 1},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is False
    assert "timed out" in (raw.get("error") or "").lower()


def test_bash_cancel(tmp_path: Path):
    cancel = asyncio.Event()

    async def _scenario():
        if sys.platform == "win32":
            cmd = "ping -n 10 127.0.0.1 >NUL"
        else:
            cmd = "sleep 10"
        task = asyncio.create_task(
            execute_coding_tool(
                "bash",
                {"command": cmd, "timeout_sec": 30},
                workspace=str(tmp_path),
                cancel_event=cancel,
            )
        )
        await asyncio.sleep(0.2)
        cancel.set()
        return await task

    raw = _run(_scenario())
    assert raw["ok"] is False
    assert "cancel" in (raw.get("error") or "").lower()
