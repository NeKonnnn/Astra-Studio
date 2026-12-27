"""Unit tests for coding loop helpers (intents, fallbacks, mutation notes)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

from backend.coding_agent.loop import (
    _execute_direct_write_fallback,
    _execute_json_files_scaffold,
    _llm_wait_status_message,
    _log_coding_run_summary,
    _mutation_note_from_raw,
    _parse_files_json_payload,
    _parse_simple_write_request,
    _wants_multi_file_project,
    _wants_write,
)


def test_parse_simple_write_hello_py():
    spec = _parse_simple_write_request("создай hello.py с print hello world")
    assert spec is not None
    path, content = spec
    assert path == "hello.py"
    assert "print" in content


def test_wants_write_and_multi_file():
    msgs = [{"role": "user", "content": "сделай проект змейки на pygame по файлам"}]
    assert _wants_write(msgs, plan_mode=False) is True
    assert _wants_multi_file_project(msgs[0]["content"]) is True
    assert _wants_write(msgs, plan_mode=True) is False


def test_wants_write_followup_implement():
    msgs = [
        {"role": "user", "content": "сделай игру змейка с разбивкой по файлам"},
        {"role": "assistant", "content": "Вот план..."},
        {"role": "user", "content": "Да, начинай реализовывать!"},
    ]
    assert _wants_write(msgs, plan_mode=False) is True
    assert _wants_multi_file_project(
        "\n".join(m["content"] for m in msgs if m["role"] == "user")
    ) is True


def test_parse_files_json_payload_plain_and_fenced():
    plain = '{"files":[{"path":"a.py","content":"1"},{"path":"b.py","content":"2"}]}'
    assert _parse_files_json_payload(plain) == [("a.py", "1"), ("b.py", "2")]

    fenced = 'Вот файлы:\n```json\n{"files":[{"path":"x.txt","content":"hi"}]}\n```\n'
    assert _parse_files_json_payload(fenced) == [("x.txt", "hi")]

    assert _parse_files_json_payload("no json here") == []
    assert _parse_files_json_payload('{"files":[{"path":"../evil","content":"x"}]}') == []


def test_mutation_note_from_raw():
    note = _mutation_note_from_raw(
        "write_file",
        {
            "ok": True,
            "path": "a.py",
            "created": True,
            "changed": True,
            "staged": False,
            "lines_added": 3,
            "lines_removed": 0,
            "action": "write",
        },
    )
    assert note is not None
    assert note["paths"] == ["a.py"]
    assert note["created"] is True
    assert _mutation_note_from_raw("ls", {"ok": True}) is None
    assert _mutation_note_from_raw("write_file", {"ok": False}) is None


def test_log_coding_run_summary_does_not_raise(caplog):
    _log_coding_run_summary(
        workspace="/tmp/ws",
        mode="coding_write_ok",
        iterations=2,
        tool_calls_executed=3,
        write_tools_executed=2,
        delete_tools_executed=0,
        mutation_notes=[
            {
                "tool": "write_file",
                "paths": ["a.py"],
                "created": True,
                "changed": True,
                "staged": False,
            }
        ],
        review_mode=False,
    )


def test_direct_write_fallback(tmp_path: Path):
    async def _run():
        return await _execute_direct_write_fallback(
            "создай hello.py",
            workspace=str(tmp_path),
            plan_mode=False,
            event_callback=None,
        )

    result = asyncio.run(_run())
    assert result is not None
    assert result.tool_calls_executed == 1
    assert (tmp_path / "hello.py").exists()


def test_json_files_scaffold(tmp_path: Path):
    class FakeProvider:
        async def chat_completion(self, *args, **kwargs):
            return SimpleNamespace(
                content='{"files":[{"path":"app/main.py","content":"print(42)\\n"},'
                '{"path":"README.md","content":"# app\\n"}]}'
            )

    async def _run():
        return await _execute_json_files_scaffold(
            "сделай мини проект",
            provider=FakeProvider(),
            model_id="local/test",
            workspace=str(tmp_path),
            plan_mode=False,
            event_callback=None,
        )

    result = asyncio.run(_run())
    assert result is not None
    assert result.tool_calls_executed == 2
    assert (tmp_path / "app" / "main.py").read_text(encoding="utf-8") == "print(42)\n"
    assert (tmp_path / "README.md").exists()


def test_llm_wait_status_mentions_write_file_after_orient():
    msg = _llm_wait_status_message(
        iteration=1,
        wants_write=True,
        wants_delete=False,
        write_tools_executed=0,
        delete_tools_executed=0,
        multi_file_project=True,
    )
    assert "write_file" in msg
    assert "раунд 2" in msg
