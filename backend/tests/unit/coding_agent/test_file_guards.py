"""Тесты pagination read_file и binary/sensitive guards."""

from __future__ import annotations

import asyncio
from pathlib import Path

from backend.coding_agent.tools import execute_coding_tool


def _run(coro):
    return asyncio.run(coro)


def test_read_file_pagination_next_offset(tmp_path: Path):
    lines = [f"line-{i}" for i in range(1, 51)]
    (tmp_path / "big.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    raw = _run(
        execute_coding_tool(
            "read_file",
            {"path": "big.txt", "offset": 1, "limit": 10},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is True
    assert raw.get("lines_returned") == 10
    assert raw.get("total_lines") == 50
    assert raw.get("next_offset") == 11
    assert raw.get("truncated") is True
    assert "offset=11" in (raw.get("output") or "")

    raw2 = _run(
        execute_coding_tool(
            "read_file",
            {"path": "big.txt", "offset": 41, "limit": 20},
            workspace=str(tmp_path),
        )
    )
    assert raw2["ok"] is True
    assert raw2.get("next_offset") is None
    assert raw2.get("truncated") is False
    assert raw2.get("lines_returned") == 10


def test_sensitive_write_blocked(tmp_path: Path):
    raw = _run(
        execute_coding_tool(
            "write_file",
            {"path": ".env", "content": "SECRET=1\n"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is False
    assert "sensitive" in (raw.get("error") or "").lower()
    assert not (tmp_path / ".env").exists()


def test_sensitive_read_blocked(tmp_path: Path):
    (tmp_path / ".env").write_text("SECRET=1\n", encoding="utf-8")
    raw = _run(
        execute_coding_tool(
            "read_file",
            {"path": ".env"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is False
    assert "sensitive" in (raw.get("error") or "").lower()


def test_binary_read_blocked(tmp_path: Path):
    (tmp_path / "pic.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 100)
    raw = _run(
        execute_coding_tool(
            "read_file",
            {"path": "pic.png"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is False
    assert "binary" in (raw.get("error") or "").lower()
