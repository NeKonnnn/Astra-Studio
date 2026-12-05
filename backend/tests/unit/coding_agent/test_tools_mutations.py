"""Unit tests: write/edit/delete/apply_patch + mutation metadata."""

from __future__ import annotations

import asyncio
from pathlib import Path

from backend.coding_agent.tools import execute_coding_tool


def _run(coro):
    return asyncio.run(coro)


def test_write_file_creates_and_marks_created(tmp_path: Path):
    raw = _run(
        execute_coding_tool(
            "write_file",
            {"path": "hello.py", "content": "print(1)\n"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is True
    assert raw.get("created") is True
    assert raw.get("changed") is True
    assert raw.get("path") == "hello.py"
    assert raw.get("lines_added", 0) >= 1
    assert (tmp_path / "hello.py").read_text(encoding="utf-8") == "print(1)\n"


def test_write_file_overwrite_not_created(tmp_path: Path):
    (tmp_path / "a.txt").write_text("old\n", encoding="utf-8")
    raw = _run(
        execute_coding_tool(
            "write_file",
            {"path": "a.txt", "content": "new\n"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is True
    assert raw.get("created") is False
    assert raw.get("changed") is True
    assert (tmp_path / "a.txt").read_text(encoding="utf-8") == "new\n"


def test_write_file_unchanged_content(tmp_path: Path):
    (tmp_path / "same.txt").write_text("same\n", encoding="utf-8")
    raw = _run(
        execute_coding_tool(
            "write_file",
            {"path": "same.txt", "content": "same\n"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is True
    assert raw.get("created") is False
    assert raw.get("changed") is False


def test_edit_file_changes_content(tmp_path: Path):
    (tmp_path / "m.py").write_text("print('a')\n", encoding="utf-8")
    raw = _run(
        execute_coding_tool(
            "edit_file",
            {"path": "m.py", "old_string": "print('a')", "new_string": "print('b')"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is True
    assert raw.get("action") == "edit"
    assert raw.get("changed") is True
    assert "print('b')" in (tmp_path / "m.py").read_text(encoding="utf-8")


def test_delete_file_removes(tmp_path: Path):
    (tmp_path / "gone.txt").write_text("x", encoding="utf-8")
    raw = _run(
        execute_coding_tool(
            "delete_file",
            {"path": "gone.txt"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is True
    assert raw.get("action") == "delete"
    assert not (tmp_path / "gone.txt").exists()


def test_apply_patch_add_file(tmp_path: Path):
    patch = "*** Add File: pkg/mod.py\nprint('ok')\n"
    raw = _run(
        execute_coding_tool(
            "apply_patch",
            {"patch": patch},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is True
    assert raw.get("action") == "patch"
    assert "pkg/mod.py" in (raw.get("paths") or [])
    assert (tmp_path / "pkg" / "mod.py").exists()


def test_plan_mode_blocks_write(tmp_path: Path):
    raw = _run(
        execute_coding_tool(
            "write_file",
            {"path": "x.py", "content": "1"},
            workspace=str(tmp_path),
            plan_mode=True,
        )
    )
    assert raw["ok"] is False
    assert not (tmp_path / "x.py").exists()


def test_nested_write_creates_parents(tmp_path: Path):
    raw = _run(
        execute_coding_tool(
            "write_file",
            {"path": "a/b/c.txt", "content": "nested"},
            workspace=str(tmp_path),
        )
    )
    assert raw["ok"] is True
    assert raw.get("created") is True
    assert (tmp_path / "a" / "b" / "c.txt").read_text(encoding="utf-8") == "nested"
